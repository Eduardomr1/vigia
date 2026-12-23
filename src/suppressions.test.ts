import { analyzeSource } from './analyze';
import { applySuppressions, extractSuppressions } from './suppressions';
import type { Finding } from './types';

describe('extractSuppressions', () => {
  it('extracts single-line suppression with rule and reason', () => {
    const code = `
      // vigia-ignore-next-line duplicate-test-title -- intentional duplicate snapshot
      it('renders correctly', () => {});
    `;
    const result = extractSuppressions(code);
    expect(result).toHaveLength(1);
    expect(result[0]).toEqual({
      commentLine: 2,
      targetLine: 3,
      rules: ['duplicate-test-title'],
      reason: 'intentional duplicate snapshot',
      column: expect.any(Number),
    });
  });

  it('extracts block comment suppression', () => {
    const code = `
      /* vigia-ignore-next-line no-assertion -- legacy test migration */
      test('legacy run', () => {});
    `;
    const result = extractSuppressions(code);
    expect(result).toHaveLength(1);
    expect(result[0]?.rules).toEqual(['no-assertion']);
    expect(result[0]?.reason).toBe('legacy test migration');
    expect(result[0]?.targetLine).toBe(3);
  });

  it('handles wildcard suppression when no specific rule is passed', () => {
    const code = `
      // vigia-ignore-next-line -- external integration test
      it('calls api', () => {});
    `;
    const result = extractSuppressions(code);
    expect(result).toHaveLength(1);
    expect(result[0]?.rules).toEqual(['*']);
    expect(result[0]?.reason).toBe('external integration test');
  });

  it('captures suppression without reason', () => {
    const code = `
      // vigia-ignore-next-line tautology
      expect(true).toBe(true);
    `;
    const result = extractSuppressions(code);
    expect(result).toHaveLength(1);
    expect(result[0]?.rules).toEqual(['tautology']);
    expect(result[0]?.reason).toBeUndefined();
  });

  it('parses multiple rules separated by comma or space', () => {
    const code = `
      // vigia-ignore-next-line duplicate-test-title, no-assertion -- dual suppression
      it('complex legacy test', () => {});
    `;
    const result = extractSuppressions(code);
    expect(result).toHaveLength(1);
    expect(result[0]?.rules).toEqual(['duplicate-test-title', 'no-assertion']);
    expect(result[0]?.reason).toBe('dual suppression');
  });

  it('ignores lines without comment syntax even if trigger word appears in string', () => {
    const code = `
      const msg = "vigia-ignore-next-line should not trigger";
      it('valid', () => { expect(1).toBe(1); });
    `;
    const result = extractSuppressions(code);
    expect(result).toHaveLength(0);
  });
});

describe('applySuppressions', () => {
  const dummyFinding: Finding = {
    rule: 'tautology',
    severity: 'P1',
    file: 'demo.test.ts',
    line: 5,
    column: 5,
    message: 'Tautology detected',
    hint: 'Fix assertion',
  };

  it('filters out matching finding on target line', () => {
    const suppressions = [
      {
        commentLine: 4,
        targetLine: 5,
        rules: ['tautology'],
        reason: 'verified baseline equivalence',
        column: 1,
      },
    ];

    const findings = applySuppressions([dummyFinding], suppressions, 'demo.test.ts');
    expect(findings).toHaveLength(0);
  });

  it('emits unjustified-suppression when suppression lacks reason', () => {
    const suppressions = [
      {
        commentLine: 4,
        targetLine: 5,
        rules: ['tautology'],
        column: 1,
      },
    ];

    const findings = applySuppressions([dummyFinding], suppressions, 'demo.test.ts');
    expect(findings).toHaveLength(1);
    expect(findings[0]?.rule).toBe('unjustified-suppression');
    expect(findings[0]?.severity).toBe('P2');
  });

  it('emits unused-suppression warning when suppression targets a line with no violations', () => {
    const suppressions = [
      {
        commentLine: 10,
        targetLine: 11,
        rules: ['no-assertion'],
        reason: 'supposedly has no assertion',
        column: 1,
      },
    ];

    const findings = applySuppressions([], suppressions, 'demo.test.ts');
    expect(findings).toHaveLength(1);
    expect(findings[0]?.rule).toBe('unused-suppression');
    expect(findings[0]?.severity).toBe('P3');
  });

  it('integrates seamlessly with analyzeSource', () => {
    const code = `
      it('suppressed tautology', () => {
        // vigia-ignore-next-line tautology -- testing custom equivalence
        expect(1).toBe(1);
      });
    `;
    const findings = analyzeSource('test.spec.ts', code);
    expect(findings.filter((f) => f.rule === 'tautology')).toHaveLength(0);
    expect(findings.filter((f) => f.rule === 'unused-suppression')).toHaveLength(0);
  });

  it('suppresses uninvoked-matcher and conditional-assertion when annotated with valid justification', () => {
    const code = `
      it('suppresses new AST rules with reason', () => {
        // vigia-ignore-next-line uninvoked-matcher -- testing property reference
        expect(target).toBeDefined;

        if (ready) {
          // vigia-ignore-next-line conditional-assertion -- testing intentional branch
          expect(ready).toBe(true);
        }
      });
    `;
    const findings = analyzeSource('test.spec.ts', code);
    expect(findings.filter((f) => f.rule === 'uninvoked-matcher')).toHaveLength(0);
    expect(findings.filter((f) => f.rule === 'conditional-assertion')).toHaveLength(0);
    expect(findings.filter((f) => f.rule === 'unused-suppression')).toHaveLength(0);
  });

  it('suppresses swallowed-assertion-error and async-callback-in-sync-iterator with valid justification', () => {
    const code = `
      it('suppresses async and catch rules with reason', async () => {
        try {
          expect(await probe()).toBe(true);
        // vigia-ignore-next-line swallowed-assertion-error -- intentional best-effort probe
        } catch (err) {
          logDiagnostic(err);
        }

        // vigia-ignore-next-line async-callback-in-sync-iterator -- fire-and-forget audit fixture
        items.forEach(async (item) => {
          expect(await check(item)).toBe(true);
        });
      });
    `;
    const findings = analyzeSource('test.spec.ts', code);
    expect(findings.filter((f) => f.rule === 'swallowed-assertion-error')).toHaveLength(0);
    expect(findings.filter((f) => f.rule === 'async-callback-in-sync-iterator')).toHaveLength(0);
    expect(findings.filter((f) => f.rule === 'unused-suppression')).toHaveLength(0);
  });

  it('suppresses non-deterministic-test-input and shared-mutable-test-state with valid justification', () => {
    const code = `
      describe('suppressed flaky rules', () => {
        // vigia-ignore-next-line shared-mutable-test-state -- intentional sequential step counter
        let step = 0;

        it('step one', () => {
          step += 1;
          // vigia-ignore-next-line non-deterministic-test-input -- verifying clock sanity range
          expect(Date.now()).toBeGreaterThan(0);
        });

        it('step two', () => {
          step += 1;
          expect(step).toBeGreaterThan(0);
        });
      });
    `;
    const findings = analyzeSource('test.spec.ts', code);
    expect(findings.filter((f) => f.rule === 'non-deterministic-test-input')).toHaveLength(0);
    expect(findings.filter((f) => f.rule === 'shared-mutable-test-state')).toHaveLength(0);
    expect(findings.filter((f) => f.rule === 'unused-suppression')).toHaveLength(0);
  });

  it('suppresses async-test-with-done-callback and weak-mock-call-assertion with valid justification', () => {
    const code = `
      describe('suppressed v1.11.0 rules', () => {
        // vigia-ignore-next-line async-test-with-done-callback -- legacy bridge under migration
        it('bridges async setup and done callback', async (done) => {
          await setupBridge();
          expect(ready).toBe(true);
          done();
        });

        it('checks presence only on legacy hook spy', () => {
          const spy = jest.fn();
          triggerLegacyHook(spy);
          // vigia-ignore-next-line weak-mock-call-assertion -- payload shape is unverified in legacy smoke test
          expect(spy).toHaveBeenCalled();
        });
      });
    `;
    const findings = analyzeSource('test.spec.ts', code);
    expect(findings.filter((f) => f.rule === 'async-test-with-done-callback')).toHaveLength(0);
    expect(findings.filter((f) => f.rule === 'weak-mock-call-assertion')).toHaveLength(0);
    expect(findings.filter((f) => f.rule === 'unused-suppression')).toHaveLength(0);
  });

  it('suppresses early-return-before-assertion with valid justification', () => {
    const code = `
      it('skips when environment capability is unavailable', () => {
        if (!supportsFeature()) {
          // vigia-ignore-next-line early-return-before-assertion -- optional environment guard
          return;
        }
        expect(runFeature()).toBe(true);
      });
    `;
    const findings = analyzeSource('test.spec.ts', code);
    expect(findings.filter((f) => f.rule === 'early-return-before-assertion')).toHaveLength(0);
    expect(findings.filter((f) => f.rule === 'unused-suppression')).toHaveLength(0);
  });

  it('suppresses unawaited-testing-library-async with valid justification', () => {
    const code = `
      it('fires background waitFor intentionally', () => {
        // vigia-ignore-next-line unawaited-testing-library-async -- intentional fire-and-forget flush
        waitFor(() => expect(flushed).toBe(true));
        expect(ready).toBe(true);
      });
    `;
    const findings = analyzeSource('test.spec.ts', code);
    expect(findings.filter((f) => f.rule === 'unawaited-testing-library-async')).toHaveLength(0);
    expect(findings.filter((f) => f.rule === 'unused-suppression')).toHaveLength(0);
  });

  it('suppresses broad-error-assertion and unverified-loop-assertion with valid justification', () => {
    const code = `
      it('accepts generic third-party error intentionally', () => {
        // vigia-ignore-next-line broad-error-assertion -- vendor error message varies across OS locales
        expect(() => parseLocale()).toThrow();
      });

      it('iterates dynamic fixtures intentionally', () => {
        // vigia-ignore-next-line unverified-loop-assertion -- fixture array validated by test setup
        fixtures.forEach((item) => {
          expect(item.ok).toBe(true);
        });
      });
    `;
    const findings = analyzeSource('test.spec.ts', code);
    expect(findings.filter((f) => f.rule === 'broad-error-assertion')).toHaveLength(0);
    expect(findings.filter((f) => f.rule === 'unverified-loop-assertion')).toHaveLength(0);
    expect(findings.filter((f) => f.rule === 'unused-suppression')).toHaveLength(0);
  });

  it('suppresses spy-not-restored with valid justification', () => {
    const code = `
      it('intentionally keeps global telemetry spy active across suite', () => {
        // vigia-ignore-next-line spy-not-restored -- restored by global vitest setupFiles hook
        const spy = vi.spyOn(telemetry, 'track');
        telemetry.track('boot');
        expect(spy).toHaveBeenCalledWith('boot');
      });
    `;
    const findings = analyzeSource('test.spec.ts', code);
    expect(findings.filter((f) => f.rule === 'spy-not-restored')).toHaveLength(0);
    expect(findings.filter((f) => f.rule === 'unused-suppression')).toHaveLength(0);
    expect(findings.filter((f) => f.rule === 'unjustified-suppression')).toHaveLength(0);
  });

  it('suppresses uncleaned-global-env-mutation with valid justification', () => {
    const code = `
      it('intentionally sets global test flag cleaned by global setupFiles', () => {
        // vigia-ignore-next-line uncleaned-global-env-mutation -- reset in global vitest afterEach setup
        process.env.VIGIA_MODE = 'audit';
        expect(process.env.VIGIA_MODE).toBe('audit');
      });
    `;
    const findings = analyzeSource('test.spec.ts', code);
    expect(findings.filter((f) => f.rule === 'uncleaned-global-env-mutation')).toHaveLength(0);
    expect(findings.filter((f) => f.rule === 'unused-suppression')).toHaveLength(0);
    expect(findings.filter((f) => f.rule === 'unjustified-suppression')).toHaveLength(0);
  });
});
