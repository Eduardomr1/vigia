import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs, resolveFailOn, resolveMinScore, runCli, shouldFail } from './cli';
import {
  countBySeverity,
  formatGithubAnnotations,
  renderCodeframeSnippet,
  renderExecutiveTable,
  renderJson,
  renderJunitXml,
  renderReport,
  renderRuleCatalog,
  renderTerminalReport,
} from './report';
import { RULE_CATALOG } from './rules';
import type { Finding } from './types';

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    rule: 'no-assertion',
    severity: 'P1',
    file: 'src/a.test.ts',
    line: 10,
    column: 3,
    message: 'Test "x" contains no assertion.',
    hint: 'Add an expect.',
    ...overrides,
  };
}

describe('renderReport', () => {
  it('reports when there are no findings', () => {
    const report = renderReport({ findings: [], filesAnalyzed: 4 });
    expect(report).toContain('No findings in 4 test files');
  });

  it('matches the singular with a single file', () => {
    expect(renderReport({ findings: [], filesAnalyzed: 1 })).toContain('1 test file');
  });

  it('includes the summary by severity', () => {
    const report = renderReport({
      findings: [finding(), finding({ severity: 'P3' })],
      filesAnalyzed: 1,
    });
    expect(report).toContain('**1 P1**');
    expect(report).toContain('**1 P3**');
  });

  it('omits severities with no findings', () => {
    const report = renderReport({ findings: [finding()], filesAnalyzed: 1 });
    expect(report).not.toContain('P2');
  });

  it('groups by file', () => {
    const report = renderReport({
      findings: [finding({ file: 'a.test.ts' }), finding({ file: 'b.test.ts' })],
      filesAnalyzed: 2,
    });
    expect(report).toContain('`a.test.ts`');
    expect(report).toContain('`b.test.ts`');
  });

  it('sorts P1s before P3s within a file', () => {
    const report = renderReport({
      findings: [finding({ severity: 'P3', line: 1 }), finding({ severity: 'P1', line: 99 })],
      filesAnalyzed: 1,
    });
    expect(report.indexOf('**P1**')).toBeLessThan(report.indexOf('**P3**'));
  });

  it('includes the fix suggestion', () => {
    expect(renderReport({ findings: [finding()], filesAnalyzed: 1 })).toContain(
      'Add an expect.',
    );
  });

  it('leaves a marker so the comment can be updated', () => {
    expect(renderReport({ findings: [finding()], filesAnalyzed: 1 })).toContain(
      '<!-- vigia -->',
    );
  });

  it('includes executive summary table header and row entries', () => {
    const report = renderReport({
      findings: [
        finding({ file: 'src/core.test.ts', line: 42, rule: 'no-assertion', severity: 'P1' }),
      ],
      filesAnalyzed: 1,
    });
    expect(report).toContain('### Executive Summary');
    expect(report).toContain('| File | Line | Severity | Rule | Message |');
    expect(report).toContain('| `src/core.test.ts` | 42 | **P1** | `no-assertion` |');
  });
});

describe('renderExecutiveTable', () => {
  it('formats rows and escapes pipe characters in message', () => {
    const table = renderExecutiveTable([
      finding({ message: 'Found pipe | character in assertion' }),
    ]);
    expect(table).toContain('Found pipe \\| character in assertion');
    expect(table).toContain('| :--- | :---: | :---: | :--- | :--- |');
  });
});

describe('countBySeverity', () => {
  it('counts by severity', () => {
    expect(
      countBySeverity([finding(), finding(), finding({ severity: 'P2' })]),
    ).toEqual({ P1: 2, P2: 1, P3: 0 });
  });

  it('returns zeros with no findings', () => {
    expect(countBySeverity([])).toEqual({ P1: 0, P2: 0, P3: 0 });
  });
});

describe('renderJson', () => {
  it('formats clean JSON structure for empty findings', () => {
    const jsonStr = renderJson({ findings: [], filesAnalyzed: 3 });
    const parsed = JSON.parse(jsonStr);

    expect(parsed).toEqual({
      summary: {
        filesAnalyzed: 3,
        totalFindings: 0,
        p1: 0,
        p2: 0,
        p3: 0,
      },
      findings: [],
    });
  });

  it('formats JSON structure with findings and severity totals', () => {
    const f1 = finding({ rule: 'uninvoked-matcher', severity: 'P1', line: 12, column: 5 });
    const f2 = finding({ rule: 'conditional-assertion', severity: 'P2', line: 25, column: 9 });
    const jsonStr = renderJson({ findings: [f1, f2], filesAnalyzed: 2 });
    const parsed = JSON.parse(jsonStr);

    expect(parsed.summary).toEqual({
      filesAnalyzed: 2,
      totalFindings: 2,
      p1: 1,
      p2: 1,
      p3: 0,
    });
    expect(parsed.findings).toHaveLength(2);
    expect(parsed.findings[0]).toEqual({
      rule: 'uninvoked-matcher',
      severity: 'P1',
      file: 'src/a.test.ts',
      line: 12,
      column: 5,
      message: 'Test "x" contains no assertion.',
      hint: 'Add an expect.',
    });
  });
});

describe('CLI formatting and options', () => {
  it('outputs markdown comment with executive summary via --format markdown', () => {
    const result = runCli(['--files', 'src/report.test.ts', '--format', 'markdown'], { writeStdout: false });
    expect(result.outputText).toContain('## Vigía');
    expect(result.outputText).toContain('No findings in 1 test file.');
  });

  it('outputs structured JSON via --format json', () => {
    const result = runCli(['--files', 'src/report.test.ts', '--format', 'json'], { writeStdout: false });
    const parsed = JSON.parse(result.outputText);
    expect(parsed.summary.filesAnalyzed).toBe(1);
    expect(parsed.summary.totalFindings).toBe(0);
    expect(Array.isArray(parsed.findings)).toBe(true);
  });

  it('outputs empty string via --format github when no findings exist and writes annotations with -o', () => {
    const clean = runCli(['--files', 'src/report.test.ts', '--format', 'github'], {
      writeStdout: false,
    });
    expect(clean.exitCode).toBe(0);
    expect(clean.outputText).toBe('');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vigia-gh-'));
    try {
      const fixture = path.join(tmpDir, 'bad.test.ts');
      fs.writeFileSync(
        fixture,
        [
          "describe('gh', () => {",
          "  it('empty', () => {});",
          "  it('broad', () => { expect(() => boom()).toThrow(); });",
          "  it.skip('skipped', () => { expect(compute()).toBe(1); });",
          '});',
        ].join('\n'),
        'utf8',
      );
      const outFile = path.join(tmpDir, 'annotations.txt');
      const res = runCli(['--files', fixture, '--format=GITHUB', '-o', outFile], {
        writeStdout: false,
      });
      expect(res.exitCode).toBe(1);
      expect(res.outputFile).toBe(outFile);
      const written = fs.readFileSync(outFile, 'utf8');
      expect(written).toContain('::error file=');
      expect(written).toContain('title=vigia (no-assertion)::');
      expect(written).toContain('::warning file=');
      expect(written).toContain('title=vigia (broad-error-assertion)::');
      expect(written).toContain('::notice file=');
      expect(written).toContain('title=vigia (skipped-test)::');
      expect(written).not.toContain('\\');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('parses --fail-on flags correctly', () => {
    expect(parseArgs(['--fail-on', 'p2']).failOn).toBe('P2');
    expect(parseArgs(['--fail-on=p3']).failOn).toBe('P3');
    expect(parseArgs(['--fail-on', 'P1']).failOn).toBe('P1');
    expect(parseArgs([]).failOn).toBeUndefined();
    expect(resolveFailOn('p2')).toBe('P2');
    expect(resolveFailOn('invalid')).toBe('P1');
  });

  it('evaluates exit threshold correctly with shouldFail', () => {
    const p1Finding = finding({ severity: 'P1' });
    const p2Finding = finding({ severity: 'P2' });
    const p3Finding = finding({ severity: 'P3' });

    // Under default P1 threshold
    expect(shouldFail([], 'P1')).toBe(false);
    expect(shouldFail([p3Finding], 'P1')).toBe(false);
    expect(shouldFail([p2Finding], 'P1')).toBe(false);
    expect(shouldFail([p1Finding], 'P1')).toBe(true);

    // Under P2 threshold (fails on P1 or P2)
    expect(shouldFail([p3Finding], 'P2')).toBe(false);
    expect(shouldFail([p2Finding], 'P2')).toBe(true);
    expect(shouldFail([p1Finding], 'P2')).toBe(true);

    // Under P3 threshold (fails on any finding)
    expect(shouldFail([p3Finding], 'P3')).toBe(true);
    expect(shouldFail([], 'P3')).toBe(false);
  });

  it('parses --list-rules, --quiet, and -q flags without swallowing paths', () => {
    expect(parseArgs([])).toMatchObject({ listRules: false, quiet: false, root: '.' });
    expect(parseArgs(['--list-rules'])).toMatchObject({ listRules: true, quiet: false });
    expect(parseArgs(['--quiet', 'tests'])).toMatchObject({ quiet: true, root: 'tests' });
    expect(parseArgs(['-q', '--files', 'a.test.ts'])).toMatchObject({
      quiet: true,
      files: ['a.test.ts'],
    });
  });

  it('lists all RULE_CATALOG entries as formatted table or JSON via --list-rules', () => {
    const tableRun = runCli(['--list-rules'], { writeStdout: false });
    expect(tableRun.exitCode).toBe(0);
    expect(tableRun.outputText).toContain(`Vigía AST Rule Catalog (${RULE_CATALOG.length} rules)`);

    expect.hasAssertions();
    for (const entry of RULE_CATALOG) {
      expect(tableRun.outputText).toContain(entry.id);
    }

    const jsonRun = runCli(['--list-rules', '--format', 'json'], { writeStdout: false });
    expect(jsonRun.exitCode).toBe(0);
    const parsed = JSON.parse(jsonRun.outputText) as {
      totalRules: number;
      rules: { id: string; severity: string; description: string }[];
    };
    expect(parsed.totalRules).toBe(RULE_CATALOG.length);
    expect(parsed.rules).toHaveLength(RULE_CATALOG.length);
    expect(parsed.rules.map((r) => r.id)).toEqual(RULE_CATALOG.map((e) => e.id));
  });

  it('writes --list-rules markdown output to file via -o', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vigia-rules-'));
    try {
      const outPath = path.join(tmpDir, 'rules.md');
      const result = runCli(['--list-rules', '--format', 'markdown', '-o', outPath], {
        writeStdout: false,
      });
      expect(result.exitCode).toBe(0);
      expect(result.outputFile).toBe(outPath);
      const written = fs.readFileSync(outPath, 'utf8');
      expect(written).toContain('| Rule ID | Severity | Description |');
      expect(written).toContain('`no-assertion`');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('parses config, rule selection, ignore, and baseline CLI flags', () => {
    const parsed = parseArgs([
      '--config',
      'custom.vigiarc.json',
      '--disable-rule',
      'skipped-test,duplicate-test-title',
      '--enable=skipped-test',
      '--only-rules=no-assertion,tautology',
      '--ignore',
      '**/fixtures/**',
      '--ignore=e2e/**',
      '--baseline=.vigia-baseline.json',
      '--update-baseline',
      'tests',
    ]);

    expect(parsed).toMatchObject({
      configPath: 'custom.vigiarc.json',
      disableRules: ['skipped-test', 'duplicate-test-title'],
      enableRules: ['skipped-test'],
      onlyRules: ['no-assertion', 'tautology'],
      ignore: ['**/fixtures/**', 'e2e/**'],
      baselinePath: '.vigia-baseline.json',
      updateBaseline: true,
      root: 'tests',
    });
  });
});

describe('renderCodeframeSnippet', () => {
  const sampleSource = [
    "describe('math', () => {",
    "  it('checks equality', () => {",
    '    expect(true).toBe(true);',
    '  });',
    '});',
  ].join('\n');

  it('renders 1-based +/- 1 line context with > marker and aligned ^ caret', () => {
    const snippet = renderCodeframeSnippet(sampleSource, 3, 5);
    expect(snippet).toBe(
      [
        "  2 |   it('checks equality', () => {",
        '> 3 |     expect(true).toBe(true);',
        '    |     ^',
        '  4 |   });',
      ].join('\n'),
    );
  });

  it('handles file boundaries, trailing newline, tabs, and custom contextLines', () => {
    const firstLine = renderCodeframeSnippet(`${sampleSource}\n`, 1, 1);
    expect(firstLine).toBe(
      [
        "> 1 | describe('math', () => {",
        '    | ^',
        "  2 |   it('checks equality', () => {",
      ].join('\n'),
    );

    const lastLine = renderCodeframeSnippet(`${sampleSource}\n`, 5, 1);
    expect(lastLine).toBe(['  4 |   });', '> 5 | });', '    | ^'].join('\n'));

    const tight = renderCodeframeSnippet('\tconst x = 1;', 1, 2, { contextLines: 0 });
    expect(tight).toBe(['> 1 | \tconst x = 1;', '    | \t^'].join('\n'));
  });

  it('pads multi-digit line numbers and returns empty string for invalid inputs', () => {
    const tenLines = Array.from({ length: 11 }, (_, idx) => `const line${idx + 1} = ${idx + 1};`).join('\n');
    const snippet = renderCodeframeSnippet(tenLines, 10, 7);
    expect(snippet).toContain('   9 | const line9 = 9;');
    expect(snippet).toContain('> 10 | const line10 = 10;');
    expect(snippet).toContain('     |       ^');
    expect(snippet).toContain('  11 | const line11 = 11;');

    expect(renderCodeframeSnippet('', 1, 1)).toBe('');
    expect(renderCodeframeSnippet(sampleSource, 0, 1)).toBe('');
    expect(renderCodeframeSnippet(sampleSource, 99, 1)).toBe('');
  });

  it('handles CRLF line endings and clamps invalid or out-of-range columns', () => {
    const crlf = "const a = 1;\r\nexpect(a).toBe(1);\r\nconst b = 2;";
    const clampedHigh = renderCodeframeSnippet(crlf, 2, 999, { contextLines: 0 });
    expect(clampedHigh).toBe(['> 2 | expect(a).toBe(1);', '    |                   ^'].join('\n'));

    const clampedLow = renderCodeframeSnippet(crlf, 2, 0, { contextLines: 0 });
    expect(clampedLow).toBe(['> 2 | expect(a).toBe(1);', '    | ^'].join('\n'));
  });
});

describe('renderTerminalReport', () => {
  it('renders empty state cleanly', () => {
    expect(renderTerminalReport({ findings: [], filesAnalyzed: 2 })).toBe(
      'No findings in 2 file(s).\n',
    );
  });

  it('embeds codeframe snippets when source text is available and omits gracefully otherwise', () => {
    const f1 = finding({ file: 'a.test.ts', line: 2, column: 3, rule: 'no-assertion' });
    const f2 = finding({ file: 'missing.test.ts', line: 5, column: 1, severity: 'P2' });
    const sources = new Map<string, string>([
      ['a.test.ts', "describe('a', () => {\n  it('x', () => {});\n});"],
    ]);

    const output = renderTerminalReport({ findings: [f1, f2], filesAnalyzed: 2 }, sources);
    expect(output).toContain('a.test.ts:2:3  P1  no-assertion');
    expect(output).toContain("> 2 |   it('x', () => {});");
    expect(output).toContain('    |   ^');
    expect(output).toContain('missing.test.ts:5:1  P2  no-assertion');
    expect(output).toContain('2 finding(s): 1 P1, 1 P2, 0 P3');

    const withoutSources = renderTerminalReport({ findings: [f2], filesAnalyzed: 1 });
    expect(withoutSources).toBe(
      'missing.test.ts:5:1  P2  no-assertion  Test "x" contains no assertion.\n\n1 finding(s): 0 P1, 1 P2, 0 P3\n',
    );
  });
});

describe('renderRuleCatalog', () => {
  it('supports text, json, and markdown formats for all RULE_CATALOG entries', () => {
    const text = renderRuleCatalog(RULE_CATALOG, 'text');
    expect(text).toContain('Rule ID');
    expect(text).toContain('Severity');
    expect(text).toContain('no-assertion');

    const json = JSON.parse(renderRuleCatalog(RULE_CATALOG, 'json')) as {
      totalRules: number;
      rules: { id: string }[];
    };
    expect(json.totalRules).toBe(RULE_CATALOG.length);

    const md = renderRuleCatalog(RULE_CATALOG, 'markdown');
    expect(md).toContain(`## Vigía AST Rule Catalog (${RULE_CATALOG.length} rules)`);
    expect(md).toContain('| `no-assertion` | **P1** |');
  });
});

describe('formatGithubAnnotations', () => {
  it('returns an empty string when there are no findings', () => {
    expect(formatGithubAnnotations({ findings: [], filesAnalyzed: 3 })).toBe('');
  });

  it('maps P1 -> error, P2 -> warning, and P3 -> notice with exact annotation syntax', () => {
    const output = formatGithubAnnotations({
      filesAnalyzed: 2,
      findings: [
        finding({
          rule: 'no-assertion',
          severity: 'P1',
          file: 'src\\auth.test.ts',
          line: 10,
          column: 3,
          message: 'Test "x" contains no assertion.',
          hint: 'Add an expect.',
        }),
        finding({
          rule: 'broad-error-assertion',
          severity: 'P2',
          file: 'src/parser.test.ts',
          line: 22,
          column: 5,
          message: 'Broad error assertion.',
          hint: 'Pass an error matcher.',
        }),
        finding({
          rule: 'skipped-test',
          severity: 'P3',
          file: 'src/legacy.test.ts',
          line: 4,
          column: 1,
          message: '"legacy" is skipped.',
          hint: 'Re-enable or delete.',
        }),
      ],
    });

    expect(output.split('\n')).toEqual([
      '::error file=src/auth.test.ts,line=10,col=3,title=vigia (no-assertion)::Test "x" contains no assertion. Hint: Add an expect.',
      '::warning file=src/parser.test.ts,line=22,col=5,title=vigia (broad-error-assertion)::Broad error assertion. Hint: Pass an error matcher.',
      '::notice file=src/legacy.test.ts,line=4,col=1,title=vigia (skipped-test)::"legacy" is skipped. Hint: Re-enable or delete.',
    ]);
  });

  it('escapes %, CR, LF, colons, and commas in properties, escapes %, CR, LF in data, and clamps coordinates', () => {
    const output = formatGithubAnnotations({
      filesAnalyzed: 1,
      findings: [
        finding({
          rule: 'custom:rule,100%',
          severity: 'P2',
          file: 'C:\\repo\\100%,a:b\\test\r\nfile.test.ts',
          line: 0,
          column: Number.NaN,
          message: '100% failed\r\nline 2',
          hint: 'Fix 50%\nnow\rplease',
        }),
      ],
    });

    expect(output).toBe(
      '::warning file=C%3A/repo/100%25%2Ca%3Ab/test%0D%0Afile.test.ts,line=1,col=1,title=vigia (custom%3Arule%2C100%25)::100%25 failed%0D%0Aline 2 Hint: Fix 50%25%0Anow%0Dplease',
    );
  });
});

describe('baseline summary rendering', () => {
  it('renders baseline ratchet counts across terminal, markdown, and JSON formats', () => {
    const clean = {
      filesAnalyzed: 2,
      findings: [],
      baseline: { baselineTotal: 5, suppressedCount: 4, resolvedCount: 1 },
    };
    expect(renderTerminalReport(clean)).toBe(
      'No new findings in 2 file(s) (4 baselined, 1 resolved).\n',
    );
    expect(renderReport(clean)).toContain(
      'No new findings in 2 test files (4 baselined, 1 resolved).',
    );

    const withNew = {
      filesAnalyzed: 1,
      findings: [finding({ rule: 'tautology', line: 3 })],
      baseline: { baselineTotal: 3, suppressedCount: 2, resolvedCount: 1 },
    };
    expect(renderTerminalReport(withNew)).toContain(
      '1 finding(s): 1 P1, 0 P2, 0 P3 (2 baselined, 1 resolved)',
    );
    expect(renderReport(withNew)).toContain('Baseline ratchet: **2** baselined · **1** resolved.');

    const json = JSON.parse(renderJson(withNew)) as {
      summary: { baseline: { baselineTotal: number; suppressedCount: number; resolvedCount: number } };
    };
    expect(json.summary.baseline).toEqual({
      baselineTotal: 3,
      suppressedCount: 2,
      resolvedCount: 1,
    });
  });
});

describe('renderJunitXml', () => {
  it('emits passing JUnit XML with health score properties when there are no findings', () => {
    const xml = renderJunitXml({ filesAnalyzed: 3, findings: [] });
    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('<testsuites name="vigia" tests="1" failures="0" errors="0">');
    expect(xml).toContain('<property name="vigia.filesAnalyzed" value="3"/>');
    expect(xml).toContain('<property name="vigia.healthScore" value="100"/>');
    expect(xml).toContain('<property name="vigia.healthGrade" value="A"/>');
    expect(xml).toContain('All 3 analyzed test file(s) passed Vigia checks');
  });

  it('groups findings by file and escapes XML special characters', () => {
    const xml = renderJunitXml(
      {
        filesAnalyzed: 2,
        findings: [
          finding({
            file: 'src\\auth.test.ts',
            rule: 'no-assertion',
            severity: 'P1',
            line: 7,
            column: 4,
            message: 'Test "<login>" & \'logout\' has no assertion',
            hint: 'Use expect(a < b).toBe(true)',
          }),
        ],
      },
      { suiteName: 'vigia-ci' },
    );

    expect(xml).toContain('<testsuites name="vigia-ci" tests="1" failures="1" errors="0">');
    expect(xml).toContain('<testsuite name="src/auth.test.ts" tests="1" failures="1" errors="0">');
    expect(xml).toContain(
      'message="Test &quot;&lt;login&gt;&quot; &amp; &apos;logout&apos; has no assertion"',
    );
    expect(xml).toContain('Hint: Use expect(a &lt; b).toBe(true)');
  });
});

describe('CLI --format junit and --min-score gate', () => {
  it('parses --min-score and validates bounds in resolveMinScore', () => {
    expect(resolveMinScore('85')).toBe(85);
    expect(resolveMinScore('92.5')).toBe(92.5);
    expect(resolveMinScore('0')).toBe(0);
    expect(resolveMinScore('100')).toBe(100);
    expect(resolveMinScore('-5')).toBeUndefined();
    expect(resolveMinScore('101')).toBeUndefined();
    expect(resolveMinScore('abc')).toBeUndefined();
    expect(parseArgs(['--min-score', '90']).minScore).toBe(90);
    expect(parseArgs(['--min-score=82.5']).minScore).toBe(82.5);
  });

  it('emits JUnit XML via --format junit and enforces --min-score exit codes', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vigia-junit-cli-'));
    try {
      const testFile = path.join(tmpDir, 'sample.test.ts');
      fs.writeFileSync(
        testFile,
        `
          describe('sample', () => {
            it.skip('skipped case 1', () => { expect(result).toBe(1); });
            it.skip('skipped case 2', () => { expect(result).toBe(2); });
          });
        `,
        'utf8',
      );

      // P3 findings do not trigger default --fail-on P1, but drop score to 98 -> fails --min-score 99
      const junitRes = runCli(
        ['--files', testFile, '--format', 'junit', '--min-score', '99'],
        { writeStdout: false },
      );
      expect(junitRes.exitCode).toBe(1);
      expect(junitRes.outputText).toContain('<testsuites name="vigia"');
      expect(junitRes.outputText).toContain('skipped-test');

      // Same file passes when --min-score is 90
      const passRes = runCli(
        ['--files', testFile, '--format', 'junit', '--min-score', '90'],
        { writeStdout: false },
      );
      expect(passRes.exitCode).toBe(0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
