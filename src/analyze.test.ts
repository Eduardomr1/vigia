import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { analyzeFiles, collectTestFiles, isFlowFile, isTestFile } from './analyze';
import { runCli } from './cli';
import { getRuleById, RULE_CATALOG } from './rules';

describe('isTestFile', () => {
  it.each(['a.test.ts', 'b.spec.ts', 'c.test.tsx', 'd.spec.js'])(
    'recognizes %s as a test file',
    (file) => {
      expect(isTestFile(file)).toBe(true);
    },
  );

  it.each(['index.ts', 'testing.ts', 'spec.ts', 'README.md'])(
    'rejects %s',
    (file) => {
      expect(isTestFile(file)).toBe(false);
    },
  );
});

describe('analyzeFiles', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vigia-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function write(name: string, code: string): string {
    const full = path.join(dir, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, code);
    return full;
  }

  it('analyzes only test files and flows', () => {
    const test = write('a.test.ts', `it('vacia', () => {});`);
    const source = write('a.ts', `export const x = 1;`);

    const result = analyzeFiles([test, source]);
    expect(result.filesAnalyzed).toBe(1);
    expect(result.findings).toHaveLength(1);
  });

  it('detects an orphan negative assertion in a Maestro flow', () => {
    write('pantalla.tsx', `<View testID="lista" />`);
    const flow = write('flujo.yaml', '- assertNotVisible:\n    id: "no-existe"');

    const result = analyzeFiles([flow], { sourceRoot: dir });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.rule).toBe('orphan-negative-assertion');
  });

  // Without knowing which identifiers exist, any finding would be a
  // guess: the rule doesn't apply.
  it('skips the orphan-assertion rule when no source root is given', () => {
    const flow = write('flujo.yaml', '- assertNotVisible:\n    id: "no-existe"');
    expect(analyzeFiles([flow]).findings).toEqual([]);
  });

  it('accepts a negative assertion on a real identifier', () => {
    write('pantalla.tsx', `<View testID="badge-pending" />`);
    const flow = write('flujo.yaml', '- assertNotVisible:\n    id: "badge-pending"');

    expect(analyzeFiles([flow], { sourceRoot: dir }).findings).toEqual([]);
  });

  it('sorts findings by file and line', () => {
    const b = write('b.test.ts', `it('vacia', () => {});`);
    const a = write('a.test.ts', `it('vacia', () => {});`);

    const files = analyzeFiles([b, a]).findings.map((f) => f.file);
    expect([...files].sort()).toEqual(files);
  });

  // A file deleted in the PR still shows up in the diff.
  it('ignores files that no longer exist instead of failing', () => {
    const result = analyzeFiles([path.join(dir, 'borrado.test.ts')]);
    expect(result.filesAnalyzed).toBe(0);
    expect(result.findings).toEqual([]);
  });

  it('accumulates findings across several files', () => {
    const a = write('a.test.ts', `it('vacia', () => {});`);
    const b = write('b.test.ts', `it.only('enfocada', () => { expect(1).toBe(2); });`);

    expect(analyzeFiles([a, b]).findings).toHaveLength(2);
  });

  it('detects uninvoked-matcher and conditional-assertion in multi-file suite analysis', () => {
    const a = write(
      'uninvoked.test.ts',
      `it('dangling matcher', () => {
         expect(user).toBeDefined;
       });`,
    );
    const b = write(
      'conditional.test.ts',
      `it('unguarded if', () => {
         if (isValid) {
           expect(result).toBe(true);
         }
       });`,
    );

    const result = analyzeFiles([a, b]);
    expect(result.filesAnalyzed).toBe(2);
    expect(result.findings).toHaveLength(2);
    expect(result.findings.some((f) => f.rule === 'uninvoked-matcher')).toBe(true);
    expect(result.findings.some((f) => f.rule === 'conditional-assertion')).toBe(true);
  });

  it('detects swallowed-assertion-error and async-callback-in-sync-iterator in multi-file fixture analysis', () => {
    const a = write(
      'swallowed.test.ts',
      `it('swallows failure', async () => {
         try {
           const res = await fetchOrder();
           expect(res.ok).toBe(true);
         } catch (err) {
           console.error(err);
         }
       });`,
    );
    const b = write(
      'async-iter.test.ts',
      `it('iterates asynchronously', async () => {
         orders.forEach(async (order) => {
           expect(await verifyOrder(order)).toBe(true);
         });
       });`,
    );

    const result = analyzeFiles([a, b]);
    expect(result.filesAnalyzed).toBe(2);
    expect(result.findings).toHaveLength(3);
    expect(result.findings.some((f) => f.rule === 'swallowed-assertion-error')).toBe(true);
    expect(result.findings.some((f) => f.rule === 'async-callback-in-sync-iterator')).toBe(true);
    expect(result.findings.some((f) => f.rule === 'unverified-loop-assertion')).toBe(true);

    const singleRule = getRuleById('swallowed-assertion-error');
    expect(singleRule).toBeDefined();
    const filtered = analyzeFiles([a, b], { rules: singleRule ? [singleRule] : [] });
    expect(filtered.findings).toHaveLength(1);
    expect(filtered.findings[0]?.rule).toBe('swallowed-assertion-error');
  });

  it('detects non-deterministic-test-input and shared-mutable-test-state in multi-file fixture analysis', () => {
    const a = write(
      'flaky-input.test.ts',
      `it('uses unmocked Date.now', () => {
         expect(result.ts).toBe(Date.now());
       });`,
    );
    const b = write(
      'shared-state.test.ts',
      `describe('shared suite', () => {
         let total = 0;
         it('first', () => {
           total += 1;
           expect(total).toBe(1);
         });
         it('second', () => {
           total += 2;
           expect(total).toBe(3);
         });
       });`,
    );

    const result = analyzeFiles([a, b]);
    expect(result.filesAnalyzed).toBe(2);
    expect(result.findings).toHaveLength(3);
    expect(result.findings.some((f) => f.rule === 'non-deterministic-test-input')).toBe(true);
    expect(result.findings.some((f) => f.rule === 'mutable-clock-without-fake-timers')).toBe(true);
    expect(result.findings.some((f) => f.rule === 'shared-mutable-test-state')).toBe(true);

    const stateRule = getRuleById('shared-mutable-test-state');
    expect(stateRule).toBeDefined();
    const filtered = analyzeFiles([a, b], { rules: stateRule ? [stateRule] : [] });
    expect(filtered.findings).toHaveLength(1);
    expect(filtered.findings[0]?.rule).toBe('shared-mutable-test-state');
  });

  it('detects mutable-clock-without-fake-timers across assertions and comparisons while respecting fake-timer scopes', () => {
    const unmocked = write(
      'unmocked-clock.test.ts',
      `it('measures real clock', () => {
         const baseline = performance.now();
         expect(baseline).toBeGreaterThanOrEqual(0);
         expect(performance.now()).toBeLessThan(100);
         if (Date.now() > deadline) {
           throw new Error('late');
         }
       });`,
    );
    const faked = write(
      'faked-clock.test.ts',
      `describe('faked suite', () => {
         beforeEach(() => {
           vi.useFakeTimers();
           vi.setSystemTime(new Date('2026-12-13T00:00:00Z'));
         });
         it('checks deterministic clock', () => {
           const fixture = { createdAt: new Date() };
           expect(fixture.createdAt.getUTCFullYear()).toBe(2026);
           expect(Date.now()).toBe(1797120000000);
         });
       });`,
    );

    const clockRule = getRuleById('mutable-clock-without-fake-timers');
    expect(clockRule).toBeDefined();

    const result = analyzeFiles([unmocked, faked], {
      rules: clockRule ? [clockRule] : [],
    });
    expect(result.filesAnalyzed).toBe(2);
    expect(result.findings).toHaveLength(2);
    expect(result.findings.every((f) => f.rule === 'mutable-clock-without-fake-timers')).toBe(true);
    expect(result.findings[0]?.message).toContain('performance.now()');
    expect(result.findings[1]?.message).toContain('Date.now()');
  });

  it('detects async-test-with-done-callback and weak-mock-call-assertion in multi-file fixture analysis', () => {
    const a = write(
      'async-done.test.ts',
      `it('hangs runner', async (done) => {
         await processOrder();
         expect(orderReady).toBe(true);
         done();
       });`,
    );
    const b = write(
      'weak-mock.test.ts',
      `it('checks call without args', () => {
         const notifySpy = jest.fn();
         notify(notifySpy);
         expect(notifySpy).toHaveBeenCalled();
       });`,
    );

    const result = analyzeFiles([a, b]);
    expect(result.filesAnalyzed).toBe(2);
    expect(result.findings).toHaveLength(2);
    expect(result.findings.some((f) => f.rule === 'async-test-with-done-callback')).toBe(true);
    expect(result.findings.some((f) => f.rule === 'weak-mock-call-assertion')).toBe(true);

    const weakRule = getRuleById('weak-mock-call-assertion');
    expect(weakRule).toBeDefined();
    const filtered = analyzeFiles([a, b], { rules: weakRule ? [weakRule] : [] });
    expect(filtered.findings).toHaveLength(1);
    expect(filtered.findings[0]?.rule).toBe('weak-mock-call-assertion');
  });

  it('detects broad-error-assertion and unverified-loop-assertion in multi-file fixture analysis', () => {
    const a = write(
      'broad-error.test.ts',
      `it('accepts any thrown error', async () => {
         expect(() => parse('')).toThrow();
         await assert.rejects(fetchRemote());
         expect(() => safeCall()).not.toThrow();
       });`,
    );
    const b = write(
      'loop-only.test.ts',
      `it('checks dynamic list in forEach without guard', () => {
         items.forEach((item) => {
           expect(item.ready).toBe(true);
         });
       });
       it('checks static inline array safely', () => {
         [1, 2].forEach((n) => {
           expect(n).toBeGreaterThan(0);
         });
       });`,
    );

    const broadRule = getRuleById('broad-error-assertion');
    const loopRule = getRuleById('unverified-loop-assertion');
    expect(broadRule).toBeDefined();
    expect(loopRule).toBeDefined();

    const result = analyzeFiles([a, b], {
      rules: [broadRule, loopRule].filter((r): r is NonNullable<typeof r> => r !== undefined),
    });
    expect(result.filesAnalyzed).toBe(2);
    expect(result.findings).toHaveLength(3);
    expect(result.findings.filter((f) => f.rule === 'broad-error-assertion')).toHaveLength(2);
    expect(result.findings.filter((f) => f.rule === 'unverified-loop-assertion')).toHaveLength(1);
  });

  it('detects spy-not-restored in multi-file fixture analysis and respects disabledRules', () => {
    const leaked = write(
      'spy-leaked.test.ts',
      `it('leaves spy active', () => {
         const spy = jest.spyOn(api, 'fetch');
         api.fetch();
         expect(spy).toHaveBeenCalledTimes(1);
       });`,
    );
    const clean = write(
      'spy-clean.test.ts',
      `describe('restored suite', () => {
         afterEach(() => {
           vi.restoreAllMocks();
         });
         it('restores spies via hook', () => {
           const spy = vi.spyOn(api, 'fetch');
           api.fetch();
           expect(spy).toHaveBeenCalledTimes(1);
         });
       });`,
    );

    const spyRule = getRuleById('spy-not-restored');
    expect(spyRule).toBeDefined();

    const detected = analyzeFiles([leaked, clean], {
      rules: spyRule ? [spyRule] : [],
    });
    expect(detected.filesAnalyzed).toBe(2);
    expect(detected.findings).toHaveLength(1);
    expect(detected.findings[0]?.rule).toBe('spy-not-restored');
    expect(detected.findings[0]?.file).toBe(leaked);

    const suppressedByConfig = analyzeFiles([leaked, clean], {
      disabledRules: new Set(['spy-not-restored']),
    });
    expect(suppressedByConfig.findings.filter((f) => f.rule === 'spy-not-restored')).toHaveLength(0);
  });

  it('detects uncleaned-global-env-mutation in multi-file fixture analysis and respects disabledRules', () => {
    const leaked = write(
      'env-leaked.test.ts',
      `describe('leaked env', () => {
         beforeEach(() => {
           process.env.MODE = 'debug';
         });
         it('runs with mutated env and prototype', () => {
           Array.prototype.customMethod = () => 1;
           expect(process.env.MODE).toBe('debug');
         });
       });`,
    );
    const clean = write(
      'env-clean.test.ts',
      `describe('cleaned env', () => {
         afterEach(() => {
           vi.unstubAllEnvs();
           delete (Array.prototype as Record<string, unknown>).customMethod;
         });
         it('cleans env and prototype in afterEach', () => {
           process.env.MODE = 'debug';
           Array.prototype.customMethod = () => 1;
           expect(process.env.MODE).toBe('debug');
         });
       });`,
    );

    const envRule = getRuleById('uncleaned-global-env-mutation');
    expect(envRule).toBeDefined();

    const detected = analyzeFiles([leaked, clean], {
      rules: envRule ? [envRule] : [],
    });
    expect(detected.filesAnalyzed).toBe(2);
    expect(detected.findings).toHaveLength(2);
    expect(detected.findings.every((f) => f.rule === 'uncleaned-global-env-mutation')).toBe(true);
    expect(detected.findings.every((f) => f.file === leaked)).toBe(true);

    const suppressedByConfig = analyzeFiles([leaked, clean], {
      disabledRules: new Set(['uncleaned-global-env-mutation']),
    });
    expect(
      suppressedByConfig.findings.filter((f) => f.rule === 'uncleaned-global-env-mutation'),
    ).toHaveLength(0);
  });

  it('applies specific rules when given', () => {
    const a = write('a.test.ts', `it.skip('omitida', () => { expect(1).toBe(2); });`);
    expect(analyzeFiles([a], { rules: [] }).findings).toEqual([]);
  });

  it('returns empty with no files', () => {
    expect(analyzeFiles([])).toEqual({ findings: [], filesAnalyzed: 0 });
  });
});

describe('isFlowFile', () => {
  it.each(['flujo.yaml', 'flujo.yml'])('recognizes %s', (file) => {
    expect(isFlowFile(file)).toBe(true);
  });

  it('rejects other formats', () => {
    expect(isFlowFile('config.json')).toBe(false);
  });
});

describe('collectTestFiles', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vigia-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('finds test files in subdirectories', () => {
    fs.mkdirSync(path.join(dir, 'src', 'lib'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'a.test.ts'), '');
    fs.writeFileSync(path.join(dir, 'src', 'lib', 'b.spec.ts'), '');
    fs.writeFileSync(path.join(dir, 'src', 'c.ts'), '');

    expect(collectTestFiles(dir)).toHaveLength(2);
  });

  it('includes YAML E2E flows', () => {
    fs.writeFileSync(path.join(dir, 'flujo.yaml'), '');
    expect(collectTestFiles(dir)).toHaveLength(1);
  });

  it('does not walk into node_modules', () => {
    fs.mkdirSync(path.join(dir, 'node_modules', 'paquete'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'node_modules', 'paquete', 'x.test.ts'), '');

    expect(collectTestFiles(dir)).toEqual([]);
  });

  it('returns a sorted, stable list', () => {
    fs.writeFileSync(path.join(dir, 'z.test.ts'), '');
    fs.writeFileSync(path.join(dir, 'a.test.ts'), '');

    const found = collectTestFiles(dir).map((f) => path.basename(f));
    expect(found).toEqual(['a.test.ts', 'z.test.ts']);
  });

  it('tolerates a nonexistent directory', () => {
    expect(collectTestFiles(path.join(dir, 'no-existe'))).toEqual([]);
  });
});

describe('CLI integration: codeframes, --list-rules, and --quiet', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vigia-cli-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function write(name: string, code: string): string {
    const full = path.join(dir, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, code, 'utf8');
    return full;
  }

  it('renders terminal codeframe snippets with +/- 1 context and column caret', () => {
    const file = write(
      'codeframe.test.ts',
      [
        "describe('suite', () => {",
        "  it('tautological check', () => {",
        '    expect(true).toBe(true);',
        '  });',
        '});',
      ].join('\n'),
    );

    const result = runCli(['--files', file], { writeStdout: false });
    expect(result.exitCode).toBe(1);
    expect(result.outputText).toContain('tautology');
    expect(result.outputText).toContain("  2 |   it('tautological check', () => {");
    expect(result.outputText).toContain('> 3 |     expect(true).toBe(true);');
    expect(result.outputText).toContain('    |     ^');
    expect(result.outputText).toContain('  4 |   });');
  });

  it('enforces P1-only gate with --quiet when only P2/P3 findings exist', () => {
    const file = write(
      'warnings-only.test.ts',
      [
        "describe('warnings', () => {",
        "  it.skip('skipped', () => { expect(1).toBe(2); });",
        "  it('conditional', () => { if (ready) { expect(ready).toBe(true); } });",
        '});',
      ].join('\n'),
    );

    const noisy = runCli(['--files', file], { writeStdout: false });
    expect(noisy.exitCode).toBe(0);
    expect(noisy.outputText).toContain('skipped-test');
    expect(noisy.outputText).toContain('conditional-assertion');

    const quietText = runCli(['--files', file, '--quiet', '--fail-on', 'p2'], {
      writeStdout: false,
    });
    expect(quietText.exitCode).toBe(0);
    expect(quietText.outputText).toBe('No findings in 1 file(s).\n');

    const quietJson = runCli(['--files', file, '--quiet', '--format', 'json'], {
      writeStdout: false,
    });
    expect(quietJson.exitCode).toBe(0);
    const parsed = JSON.parse(quietJson.outputText) as {
      summary: { totalFindings: number; p1: number; p2: number; p3: number };
      findings: unknown[];
    };
    expect(parsed.summary).toEqual({ filesAnalyzed: 1, totalFindings: 0, p1: 0, p2: 0, p3: 0 });
    expect(parsed.findings).toEqual([]);
  });

  it('filters out P2/P3 findings while still failing on P1 when --quiet is active', () => {
    const file = write(
      'mixed.test.ts',
      [
        "describe('mixed', () => {",
        "  it.skip('skipped', () => { expect(1).toBe(2); });",
        "  it('empty', () => {});",
        '});',
      ].join('\n'),
    );

    const result = runCli(['--files', file, '--quiet'], { writeStdout: false });
    expect(result.exitCode).toBe(1);
    expect(result.outputText).toContain('no-assertion');
    expect(result.outputText).not.toContain('skipped-test');
    expect(result.outputText).toContain('1 finding(s): 1 P1, 0 P2, 0 P3');
  });

  it('inspects all registered rules via --list-rules in CLI', () => {
    const res = runCli(['--list-rules', '--format', 'json'], { writeStdout: false });
    expect(res.exitCode).toBe(0);
    const payload = JSON.parse(res.outputText) as {
      totalRules: number;
      rules: { id: string; severity: string }[];
    };
    expect(payload.totalRules).toBe(RULE_CATALOG.length);
    expect(payload.rules.some((r) => r.id === 'shared-mutable-test-state')).toBe(true);
    expect(payload.rules.some((r) => r.id === 'mutable-clock-without-fake-timers')).toBe(true);
    expect(payload.rules.some((r) => r.id === 'broad-error-assertion')).toBe(true);
    expect(payload.rules.some((r) => r.id === 'unverified-loop-assertion')).toBe(true);
    expect(payload.rules.some((r) => r.id === 'spy-not-restored')).toBe(true);
    expect(payload.rules.some((r) => r.id === 'uncleaned-global-env-mutation')).toBe(true);
  });

  it('auto-discovers .vigiarc.json, applies ignore globs, rule overrides, and CLI rule flags', () => {
    write(
      '.vigiarc.json',
      JSON.stringify({
        ignore: ['**/fixtures/**'],
        rules: {
          'skipped-test': 'off',
          'conditional-assertion': 'P1',
        },
      }),
    );
    write('fixtures/ignored.test.ts', `it('empty fixture', () => {});`);
    write(
      'unit.test.ts',
      [
        "describe('unit', () => {",
        "  it.skip('intentionally skipped', () => { expect(1 + 1).toBe(2); });",
        "  it('conditional check', () => { if (ok) { expect(ok).toBe(true); } });",
        '});',
      ].join('\n'),
    );

    const fromConfig = runCli([dir, '--format', 'json'], { writeStdout: false });
    expect(fromConfig.exitCode).toBe(1);
    const parsedConfig = JSON.parse(fromConfig.outputText) as {
      summary: { filesAnalyzed: number; totalFindings: number; p1: number };
      findings: { rule: string; severity: string }[];
    };
    expect(parsedConfig.summary.filesAnalyzed).toBe(1);
    expect(parsedConfig.summary.totalFindings).toBe(1);
    expect(parsedConfig.summary.p1).toBe(1);
    expect(parsedConfig.findings[0]).toMatchObject({
      rule: 'conditional-assertion',
      severity: 'P1',
    });

    const reEnabled = runCli([dir, '--enable-rule', 'skipped-test', '--format', 'json'], {
      writeStdout: false,
    });
    const parsedReEnabled = JSON.parse(reEnabled.outputText) as {
      findings: { rule: string }[];
    };
    expect(parsedReEnabled.findings.some((f) => f.rule === 'skipped-test')).toBe(true);

    const onlyOne = runCli([dir, '--only-rules', 'no-assertion', '--format', 'json'], {
      writeStdout: false,
    });
    expect(onlyOne.exitCode).toBe(0);
    const parsedOnly = JSON.parse(onlyOne.outputText) as { summary: { totalFindings: number } };
    expect(parsedOnly.summary.totalFindings).toBe(0);
  });

  it('supports baseline ratchet workflow with --update-baseline and --baseline', () => {
    const baselinePath = path.join(dir, '.vigia-baseline.json');
    const testFile = write(
      'legacy.test.ts',
      [
        "describe('legacy', () => {",
        "  it('first empty', () => {});",
        "  it('second empty', () => {});",
        '});',
      ].join('\n'),
    );

    const updateRes = runCli([dir, '--update-baseline', '--baseline', baselinePath], {
      writeStdout: false,
    });
    expect(updateRes.exitCode).toBe(0);
    expect(updateRes.outputText).toContain('with 2 entry/entries');
    expect(fs.existsSync(baselinePath)).toBe(true);

    const cleanRatchet = runCli([dir, '--baseline', baselinePath], { writeStdout: false });
    expect(cleanRatchet.exitCode).toBe(0);
    expect(cleanRatchet.outputText).toContain('No new findings in 1 file(s) (2 baselined, 0 resolved)');

    // Fix one legacy test and introduce a brand new tautology defect
    fs.writeFileSync(
      testFile,
      [
        "describe('legacy', () => {",
        "  it('first fixed', () => { expect(1 + 1).toBe(2); });",
        "  it('second empty', () => {});",
        "  it('brand new bug', () => { expect(true).toBe(true); });",
        '});',
      ].join('\n'),
      'utf8',
    );

    const regressed = runCli([dir, '--baseline', baselinePath, '--format', 'json'], {
      writeStdout: false,
    });
    expect(regressed.exitCode).toBe(1);
    const parsed = JSON.parse(regressed.outputText) as {
      summary: {
        totalFindings: number;
        p1: number;
        baseline: { baselineTotal: number; suppressedCount: number; resolvedCount: number };
      };
      findings: { rule: string }[];
    };
    expect(parsed.summary.totalFindings).toBe(1);
    expect(parsed.summary.p1).toBe(1);
    expect(parsed.summary.baseline).toEqual({
      baselineTotal: 2,
      suppressedCount: 1,
      resolvedCount: 1,
    });
    expect(parsed.findings[0]?.rule).toBe('tautology');
  });

  it('merges assertionHelpers from .vigiarc.json and --assertion-helper CLI flags', () => {
    write(
      '.vigiarc.json',
      JSON.stringify({
        assertionHelpers: ['assertValidOrder'],
      }),
    );
    write(
      'orders.test.ts',
      [
        "describe('orders', () => {",
        "  it('validates via config helper', () => {",
        '    assertValidOrder(buildOrder());',
        '  });',
        "  it('validates via cli helper', () => {",
        '    helpers.verifyReceipt(buildReceipt());',
        '  });',
        "  it('flags early return before assertion', () => {",
        '    if (!ready) return;',
        '    assertValidOrder(buildOrder());',
        '  });',
        '});',
      ].join('\n'),
    );

    const withoutCliFlag = runCli([dir, '--format', 'json'], { writeStdout: false });
    expect(withoutCliFlag.exitCode).toBe(1);
    const parsedWithoutCli = JSON.parse(withoutCliFlag.outputText) as {
      findings: { rule: string }[];
    };
    expect(parsedWithoutCli.findings.map((f) => f.rule)).toEqual([
      'no-assertion',
      'early-return-before-assertion',
    ]);

    const withCliFlag = runCli(
      [dir, '--assertion-helper', 'helpers.verifyReceipt', '--format', 'json'],
      { writeStdout: false },
    );
    expect(withCliFlag.exitCode).toBe(1);
    const parsedWithCli = JSON.parse(withCliFlag.outputText) as {
      findings: { rule: string }[];
    };
    expect(parsedWithCli.findings.map((f) => f.rule)).toEqual(['early-return-before-assertion']);
  });

  it('enforces maxFindings budget from --max-findings and .vigiarc.json', () => {
    write(
      'skipped.test.ts',
      [
        "describe('budget', () => {",
        "  it.skip('first', () => { expect(compute(1)).toBe(1); });",
        "  it.skip('second', () => { expect(compute(2)).toBe(2); });",
        '});',
      ].join('\n'),
    );

    const withinBudget = runCli([dir, '--max-findings', '2', '--format', 'json'], {
      writeStdout: false,
    });
    expect(withinBudget.exitCode).toBe(0);

    const exceededBudget = runCli([dir, '--max-findings=1', '--format', 'json'], {
      writeStdout: false,
    });
    expect(exceededBudget.exitCode).toBe(1);

    write('.vigiarc.json', JSON.stringify({ maxFindings: 1 }));
    const configBudget = runCli([dir, '--format', 'json'], { writeStdout: false });
    expect(configBudget.exitCode).toBe(1);
  });

  it('emits GitHub Actions annotations via --format github across P1, P2, and P3 findings', () => {
    const file = write(
      'annotations.test.ts',
      [
        "describe('annotations', () => {",
        "  it('empty test', () => {});",
        "  it('broad throw', () => { expect(() => failNow()).toThrow(); });",
        "  it('loop only', () => { items.forEach((x) => { expect(x).toBeDefined(); }); });",
        "  it.skip('deferred', () => { expect(getValue()).toBe(1); });",
        '});',
      ].join('\n'),
    );

    const res = runCli(['--files', file, '--format', 'github'], { writeStdout: false });
    expect(res.exitCode).toBe(1);
    const lines = res.outputText.trim().split('\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toMatch(
      /^::error file=.*annotations\.test\.ts,line=2,col=3,title=vigia \(no-assertion\)::.* Hint: /,
    );
    expect(lines[1]).toMatch(
      /^::warning file=.*annotations\.test\.ts,line=3,col=29,title=vigia \(broad-error-assertion\)::.* Hint: /,
    );
    expect(lines[2]).toMatch(
      /^::warning file=.*annotations\.test\.ts,line=4,col=27,title=vigia \(unverified-loop-assertion\)::.* Hint: /,
    );
    expect(lines[3]).toMatch(
      /^::notice file=.*annotations\.test\.ts,line=5,col=3,title=vigia \(skipped-test\)::.* Hint: /,
    );
  });
});
