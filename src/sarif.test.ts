import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs, runCli } from './cli';
import { RULE_CATALOG } from './rules';
import { renderSarif, validateSarifCompliance, type SarifLog } from './sarif';
import type { AnalysisResult } from './types';

describe('renderSarif - OASIS SARIF v2.1.0 compliance', () => {
  it('generates valid SARIF with empty results when there are no findings', () => {
    const emptyResult: AnalysisResult = {
      filesAnalyzed: 5,
      findings: [],
    };

    const output = renderSarif(emptyResult);
    const parsed = JSON.parse(output) as SarifLog;

    expect(parsed.version).toBe('2.1.0');
    expect(parsed.$schema).toContain('sarif-schema-2.1.0.json');
    expect(parsed.runs).toHaveLength(1);
    expect(parsed.runs[0]?.tool.driver.name).toBe('vigia');
    expect(parsed.runs[0]?.results).toEqual([]);
    expect(parsed.runs[0]?.tool.driver.rules).toEqual([]);

    const compliance = validateSarifCompliance(parsed);
    expect(compliance.valid).toBe(true);
    expect(compliance.errors).toHaveLength(0);
  });

  it('maps findings and severities to SARIF results and rules', () => {
    const sampleResult: AnalysisResult = {
      filesAnalyzed: 2,
      findings: [
        {
          rule: 'identical-expression',
          severity: 'P1',
          file: 'tests\\auth.test.ts',
          line: 42,
          column: 5,
          message: 'expect(user.id).toBe(user.id) compares an expression against itself.',
          hint: 'Compare the result against the expected outcome.',
        },
        {
          rule: 'skipped-test',
          severity: 'P3',
          file: 'tests/billing.test.ts',
          line: 12,
          column: 1,
          message: 'Test marked as skipped.',
          hint: 'Remove skip or address the underlying failure.',
        },
      ],
    };

    const output = renderSarif(sampleResult, '1.3.0');
    const parsed = JSON.parse(output) as SarifLog;

    expect(parsed.runs[0]?.tool.driver.version).toBe('1.3.0');
    expect(parsed.runs[0]?.results).toHaveLength(2);

    // Rule 1: identical-expression -> level: error (P1)
    const res1 = parsed.runs[0]?.results[0];
    expect(res1?.ruleId).toBe('identical-expression');
    expect(res1?.ruleIndex).toBe(0);
    expect(res1?.level).toBe('error');
    expect(res1?.locations[0]?.physicalLocation.artifactLocation.uri).toBe('tests/auth.test.ts');
    expect(res1?.locations[0]?.physicalLocation.region.startLine).toBe(42);
    expect(res1?.locations[0]?.physicalLocation.region.startColumn).toBe(5);

    // Rule 2: skipped-test -> level: note (P3)
    const res2 = parsed.runs[0]?.results[1];
    expect(res2?.ruleId).toBe('skipped-test');
    expect(res2?.ruleIndex).toBe(1);
    expect(res2?.level).toBe('note');
    expect(res2?.locations[0]?.physicalLocation.artifactLocation.uri).toBe('tests/billing.test.ts');

    // Rules metadata
    const rules = parsed.runs[0]?.tool.driver.rules;
    expect(rules).toHaveLength(2);
    expect(rules?.find((r) => r.id === 'identical-expression')?.defaultConfiguration.level).toBe('error');
    expect(rules?.find((r) => r.id === 'skipped-test')?.defaultConfiguration.level).toBe('note');

    const compliance = validateSarifCompliance(parsed);
    expect(compliance.valid).toBe(true);
    expect(compliance.errors).toHaveLength(0);
  });

  it('normalizes windows backward slashes in file paths', () => {
    const result: AnalysisResult = {
      filesAnalyzed: 1,
      findings: [
        {
          rule: 'no-assertion',
          severity: 'P1',
          file: 'src\\features\\users\\user.test.ts',
          line: 10,
          column: 3,
          message: 'Test has no expect.',
          hint: 'Add an assertion.',
        },
      ],
    };

    const parsed = JSON.parse(renderSarif(result)) as SarifLog;
    expect(parsed.runs[0]?.results[0]?.locations[0]?.physicalLocation.artifactLocation.uri).toBe(
      'src/features/users/user.test.ts',
    );
    const compliance = validateSarifCompliance(parsed);
    expect(compliance.valid).toBe(true);
  });

  it('generates fully compliant SARIF covering all 10 Vigía rules and severity levels', () => {
    const allRulesResult: AnalysisResult = {
      filesAnalyzed: 10,
      findings: [
        {
          rule: 'no-assertion',
          severity: 'P1',
          file: 'tests/a.test.ts',
          line: 1,
          column: 1,
          message: 'Empty test',
          hint: 'Add assert',
        },
        {
          rule: 'expect-without-matcher',
          severity: 'P1',
          file: 'tests/b.test.ts',
          line: 2,
          column: 1,
          message: 'Dangling expect',
          hint: 'Add matcher',
        },
        {
          rule: 'tautology',
          severity: 'P1',
          file: 'tests/c.test.ts',
          line: 3,
          column: 1,
          message: 'Tautology',
          hint: 'Check value',
        },
        {
          rule: 'identical-expression',
          severity: 'P1',
          file: 'tests/d.test.ts',
          line: 4,
          column: 1,
          message: 'Self compare',
          hint: 'Check target',
        },
        {
          rule: 'skipped-test',
          severity: 'P3',
          file: 'tests/e.test.ts',
          line: 5,
          column: 1,
          message: 'Skipped',
          hint: 'Remove skip',
        },
        {
          rule: 'focused-test',
          severity: 'P1',
          file: 'tests/f.test.ts',
          line: 6,
          column: 1,
          message: 'Focused',
          hint: 'Remove only',
        },
        {
          rule: 'missing-await',
          severity: 'P1',
          file: 'tests/g.test.ts',
          line: 7,
          column: 1,
          message: 'Missing await',
          hint: 'Add await',
        },
        {
          rule: 'assertion-in-catch',
          severity: 'P2',
          file: 'tests/h.test.ts',
          line: 8,
          column: 1,
          message: 'In catch',
          hint: 'Use rejects',
        },
        {
          rule: 'orphan-negative-assertion',
          severity: 'P2',
          file: 'tests/i.test.ts',
          line: 9,
          column: 1,
          message: 'Negative only',
          hint: 'Add positive baseline',
        },
        {
          rule: 'redundant-boolean-assertion',
          severity: 'P2',
          file: 'tests/j.test.ts',
          line: 10,
          column: 1,
          message: 'Redundant bool',
          hint: 'Use direct matcher',
        },
      ],
    };

    const output = renderSarif(allRulesResult, '1.6.0');
    const parsed = JSON.parse(output) as SarifLog;

    expect(parsed.runs[0]?.tool.driver.rules).toHaveLength(10);
    expect(parsed.runs[0]?.results).toHaveLength(10);

    const compliance = validateSarifCompliance(parsed);
    expect(compliance.valid).toBe(true);
    expect(compliance.errors).toEqual([]);

    expect.hasAssertions();
    for (const rule of parsed.runs[0]?.tool.driver.rules ?? []) {
      expect(rule.id).toBeTruthy();
      expect(rule.name).toBeTruthy();
      expect(rule.shortDescription.text).toBeTruthy();
      expect(rule.fullDescription?.text).toBeTruthy();
      expect(rule.help?.markdown).toContain('https://github.com/Eduardomr1/vigia#rules');
      expect(['error', 'warning', 'note']).toContain(rule.defaultConfiguration.level);
    }
  });

  it('guarantees positive 1-based startLine and startColumn', () => {
    const result: AnalysisResult = {
      filesAnalyzed: 1,
      findings: [
        {
          rule: 'tautology',
          severity: 'P1',
          file: 'test.ts',
          line: 0,
          column: 0,
          message: 'Zero indexed line test',
          hint: 'Fix',
        },
      ],
    };

    const parsed = JSON.parse(renderSarif(result)) as SarifLog;
    const region = parsed.runs[0]?.results[0]?.locations[0]?.physicalLocation.region;
    expect(region?.startLine).toBe(1);
    expect(region?.startColumn).toBe(1);
    expect(validateSarifCompliance(parsed).valid).toBe(true);
  });

  it('includes dedicated SARIF rule descriptions for timer, vacuous, and duplicate-title rules', () => {
    const result: AnalysisResult = {
      filesAnalyzed: 3,
      findings: [
        {
          rule: 'floating-timer-assertion',
          severity: 'P1',
          file: 'tests/timers.test.ts',
          line: 4,
          column: 5,
          message: 'Assertion inside setTimeout() callback.',
          hint: 'Advance fake timers.',
        },
        {
          rule: 'vacuous-assertion',
          severity: 'P1',
          file: 'tests/vacuous.test.ts',
          line: 9,
          column: 5,
          message: 'Vacuous assertion: expect({}).toBeTruthy().',
          hint: 'Assert on runtime state.',
        },
        {
          rule: 'duplicate-test-title',
          severity: 'P2',
          file: 'tests/titles.test.ts',
          line: 15,
          column: 3,
          message: 'Duplicate test title "handles login".',
          hint: 'Use unique titles.',
        },
      ],
    };

    const parsed = JSON.parse(renderSarif(result, '1.6.0')) as SarifLog;
    expect(validateSarifCompliance(parsed).valid).toBe(true);

    const driverRules = parsed.runs[0]?.tool.driver.rules ?? [];
    expect(driverRules).toHaveLength(3);
    expect.hasAssertions();
    for (const rule of driverRules) {
      expect(rule.shortDescription.text).not.toContain('Test quality rule:');
    }
    expect(driverRules.find((r) => r.id === 'duplicate-test-title')?.defaultConfiguration.level).toBe(
      'warning',
    );
  });
});

describe('validateSarifCompliance', () => {
  it('detects missing or invalid SARIF root properties', () => {
    expect(validateSarifCompliance(null).valid).toBe(false);
    expect(validateSarifCompliance({ version: '2.0.0' }).valid).toBe(false);
    expect(validateSarifCompliance({ version: '2.1.0', $schema: 'invalid' }).valid).toBe(false);
  });

  it('detects malformed runs, tools, drivers and results', () => {
    const invalidLog = {
      $schema: 'https://raw.githubusercontent.com/oasis-tcs/sarif-spec/master/Schemata/sarif-schema-2.1.0.json',
      version: '2.1.0',
      runs: [
        {
          tool: {
            driver: {
              name: '',
              version: '',
              informationUri: 'not-a-url',
              rules: [
                {
                  id: '',
                  name: '',
                  shortDescription: { text: '' },
                  defaultConfiguration: { level: 'critical' },
                },
              ],
            },
          },
          results: [
            {
              ruleId: '',
              level: 'fatal',
              message: { text: '' },
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: 'path\\with\\backslashes' },
                    region: { startLine: 0, startColumn: -1 },
                  },
                },
              ],
            },
          ],
        },
      ],
    };

    const report = validateSarifCompliance(invalidLog);
    expect(report.valid).toBe(false);
    expect(report.errors.length).toBeGreaterThan(5);
  });
});

describe('CLI --format sarif and output options (-o, --output)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vigia-sarif-test-'));
  });

  afterEach(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors on windows locks
    }
  });

  describe('parseArgs', () => {
    it('parses --format sarif and case-insensitive --format=SARIF', () => {
      const args1 = parseArgs(['--format', 'sarif']);
      expect(args1.format).toBe('sarif');

      const args2 = parseArgs(['--format=SARIF']);
      expect(args2.format).toBe('SARIF');
    });

    it('parses -o and --output with space and equals syntax', () => {
      const args1 = parseArgs(['-o', 'out.sarif']);
      expect(args1.output).toBe('out.sarif');

      const args2 = parseArgs(['--output', 'results.sarif']);
      expect(args2.output).toBe('results.sarif');

      const args3 = parseArgs(['-o=out.sarif']);
      expect(args3.output).toBe('out.sarif');

      const args4 = parseArgs(['--output=results.sarif']);
      expect(args4.output).toBe('results.sarif');
    });

    it('handles mixed flags and does not absorb consecutive flags', () => {
      const args = parseArgs(['--format', 'sarif', '-o', 'out.sarif', '--src', './src']);
      expect(args.format).toBe('sarif');
      expect(args.output).toBe('out.sarif');
      expect(args.sourceRoot).toBe('./src');

      const flagsWithoutValues = parseArgs(['-o', '--format', 'sarif']);
      expect(flagsWithoutValues.output).toBeUndefined();
      expect(flagsWithoutValues.format).toBe('sarif');
    });
  });

  describe('runCli with --format sarif', () => {
    it('outputs compliant SARIF string when format is sarif', () => {
      const fixtureFile = path.join(tmpDir, 'sample.test.ts');
      fs.writeFileSync(
        fixtureFile,
        `describe('suite', () => { it('empty', () => {}); });`,
        'utf8',
      );

      const result = runCli(['--files', fixtureFile, '--format', 'sarif'], { writeStdout: false });
      expect(result.exitCode).toBe(1); // no-assertion is P1 -> exit 1

      const parsed = JSON.parse(result.outputText) as SarifLog;
      const compliance = validateSarifCompliance(parsed);
      expect(compliance.valid).toBe(true);
      expect(parsed.runs[0]?.results).toHaveLength(1);
      expect(parsed.runs[0]?.results[0]?.ruleId).toBe('no-assertion');
    });

    it('redirects SARIF output to file using -o and creates parent directories', () => {
      const fixtureFile = path.join(tmpDir, 'valid.test.ts');
      fs.writeFileSync(
        fixtureFile,
        `describe('suite', () => { it('works', () => { expect(1).toBe(1); }); });`,
        'utf8',
      );

      const nestedOutputFile = path.join(tmpDir, 'nested', 'reports', 'scan.sarif');
      const result = runCli(
        ['--files', fixtureFile, '--format', 'sarif', '-o', nestedOutputFile],
        { writeStdout: false },
      );

      // tautology expect(1).toBe(1) is P1 -> exit 1
      expect(result.exitCode).toBe(1);
      expect(fs.existsSync(nestedOutputFile)).toBe(true);

      const content = fs.readFileSync(nestedOutputFile, 'utf8');
      const parsed = JSON.parse(content) as SarifLog;
      const compliance = validateSarifCompliance(parsed);
      expect(compliance.valid).toBe(true);
      expect(compliance.errors).toHaveLength(0);
      expect(parsed.runs[0]?.results[0]?.ruleId).toBe('tautology');
    });

    it('redirects SARIF output using --output=path syntax', () => {
      const fixtureFile = path.join(tmpDir, 'clean.test.ts');
      fs.writeFileSync(
        fixtureFile,
        `describe('clean', () => { it('valid', () => { expect(getUser()).toBe('admin'); }); });`,
        'utf8',
      );

      const outputFile = path.join(tmpDir, 'output.sarif');
      const result = runCli(
        ['--files', fixtureFile, '--format=sarif', `--output=${outputFile}`],
        { writeStdout: false },
      );

      expect(result.exitCode).toBe(0);
      expect(fs.existsSync(outputFile)).toBe(true);

      const parsed = JSON.parse(fs.readFileSync(outputFile, 'utf8')) as SarifLog;
      expect(validateSarifCompliance(parsed).valid).toBe(true);
      expect(parsed.runs[0]?.results).toHaveLength(0);
    });

    it('properly serializes mock-without-assertion rule into SARIF', () => {
      const result: AnalysisResult = {
        filesAnalyzed: 1,
        findings: [
          {
            rule: 'mock-without-assertion',
            severity: 'P2',
            file: 'src/service.test.ts',
            line: 15,
            column: 5,
            message: 'Spy/mock "apiSpy" was created with jest.spyOn but is never asserted with expect().',
            hint: 'Add an assertion.',
          },
        ],
      };
      const parsed = JSON.parse(renderSarif(result)) as SarifLog;
      expect(parsed.runs[0]?.tool.driver.rules[0]?.id).toBe('mock-without-assertion');
      expect(parsed.runs[0]?.results[0]?.level).toBe('warning');
      expect(validateSarifCompliance(parsed).valid).toBe(true);
    });

    it('properly serializes uninvoked-matcher and conditional-assertion into SARIF', () => {
      const result: AnalysisResult = {
        filesAnalyzed: 1,
        findings: [
          {
            rule: 'uninvoked-matcher',
            severity: 'P1',
            file: 'src/matcher.test.ts',
            line: 12,
            column: 5,
            message: 'Matcher ".toBeDefined" was referenced as a property without being invoked.',
            hint: 'Invoke the matcher with parentheses.',
          },
          {
            rule: 'conditional-assertion',
            severity: 'P2',
            file: 'src/conditional.test.ts',
            line: 20,
            column: 7,
            message: 'Assertion is inside an if statement without an assertion plan.',
            hint: 'Move outside conditional or declare expect.hasAssertions().',
          },
        ],
      };
      const parsed = JSON.parse(renderSarif(result)) as SarifLog;
      const rules = parsed.runs[0]?.tool.driver.rules;
      expect(rules).toHaveLength(2);
      expect(rules?.find((r) => r.id === 'uninvoked-matcher')?.defaultConfiguration.level).toBe('error');
      expect(rules?.find((r) => r.id === 'conditional-assertion')?.defaultConfiguration.level).toBe('warning');
      expect(validateSarifCompliance(parsed).valid).toBe(true);
    });

    it('serializes swallowed-assertion-error and async-callback-in-sync-iterator with v1.11.0 CLI SARIF output', () => {
      const fixtureFile = path.join(tmpDir, 'async-defects.test.ts');
      fs.writeFileSync(
        fixtureFile,
        `describe('async suite', () => {
          it('swallows and floats', async () => {
            try {
              expect(await loadItem()).toBeDefined();
            } catch (e) {
              console.error(e);
            }
            items.forEach(async (item) => {
              expect(await validate(item)).toBe(true);
            });
          });
        });`,
        'utf8',
      );

      const cliResult = runCli(['--files', fixtureFile, '--format', 'sarif'], {
        writeStdout: false,
      });
      expect(cliResult.exitCode).toBe(1);

      const parsed = JSON.parse(cliResult.outputText) as SarifLog;
      expect(parsed.runs[0]?.tool.driver.version).toBe('1.11.0');
      expect(validateSarifCompliance(parsed).valid).toBe(true);

      const driverRules = parsed.runs[0]?.tool.driver.rules ?? [];
      expect(driverRules.some((r) => r.id === 'swallowed-assertion-error')).toBe(true);
      expect(driverRules.some((r) => r.id === 'async-callback-in-sync-iterator')).toBe(true);

      expect.hasAssertions();
      for (const rule of driverRules) {
        expect(rule.shortDescription.text).not.toContain('Test quality rule:');
        expect(rule.defaultConfiguration.level).toBe('error');
      }
    });

    it('serializes non-deterministic-test-input and shared-mutable-test-state with v1.11.0 CLI SARIF output', () => {
      const fixtureFile = path.join(tmpDir, 'flaky-defects.test.ts');
      fs.writeFileSync(
        fixtureFile,
        `describe('flaky suite', () => {
          let counter = 0;
          it('uses Date.now unmocked', () => {
            counter += 1;
            expect(counter).toBeGreaterThan(0);
            expect(Date.now()).toBeGreaterThan(0);
          });
          it('mutates counter again', () => {
            counter += 1;
            expect(Math.random()).toBeLessThan(1);
          });
        });`,
        'utf8',
      );

      const cliResult = runCli(['--files', fixtureFile, '--format', 'sarif', '--fail-on', 'p2'], {
        writeStdout: false,
      });
      expect(cliResult.exitCode).toBe(1);

      const parsed = JSON.parse(cliResult.outputText) as SarifLog;
      expect(parsed.runs[0]?.tool.driver.version).toBe('1.11.0');
      expect(validateSarifCompliance(parsed).valid).toBe(true);

      const driverRules = parsed.runs[0]?.tool.driver.rules ?? [];
      expect(driverRules.some((r) => r.id === 'non-deterministic-test-input')).toBe(true);
      expect(driverRules.some((r) => r.id === 'shared-mutable-test-state')).toBe(true);

      expect.hasAssertions();
      for (const rule of driverRules) {
        expect(rule.shortDescription.text).not.toContain('Test quality rule:');
        expect(rule.defaultConfiguration.level).toBe('warning');
      }
    });

    it('serializes async-test-with-done-callback and weak-mock-call-assertion with v1.11.0 CLI SARIF output', () => {
      const fixtureFile = path.join(tmpDir, 'callback-mock-defects.test.ts');
      fs.writeFileSync(
        fixtureFile,
        `describe('v1.11.0 rules', () => {
          it('mixes async and done callback', async (done) => {
            await executeStep();
            expect(completed).toBe(true);
            done();
          });
          it('uses weak mock call assertion', () => {
            const spy = jest.fn();
            triggerAction(spy);
            expect(spy).toHaveBeenCalled();
          });
        });`,
        'utf8',
      );

      const cliResult = runCli(['--files', fixtureFile, '--format', 'sarif'], {
        writeStdout: false,
      });
      expect(cliResult.exitCode).toBe(1);

      const parsed = JSON.parse(cliResult.outputText) as SarifLog;
      expect(parsed.runs[0]?.tool.driver.version).toBe('1.11.0');
      expect(validateSarifCompliance(parsed).valid).toBe(true);

      const driverRules = parsed.runs[0]?.tool.driver.rules ?? [];
      expect(driverRules.some((r) => r.id === 'async-test-with-done-callback')).toBe(true);
      expect(driverRules.some((r) => r.id === 'weak-mock-call-assertion')).toBe(true);
      expect(
        driverRules.find((r) => r.id === 'async-test-with-done-callback')?.defaultConfiguration.level,
      ).toBe('error');
      expect(
        driverRules.find((r) => r.id === 'weak-mock-call-assertion')?.defaultConfiguration.level,
      ).toBe('warning');

      expect.hasAssertions();
      for (const rule of driverRules) {
        expect(rule.shortDescription.text).not.toContain('Test quality rule:');
      }
    });

    it('provides dedicated SARIF descriptions for every rule in RULE_CATALOG', () => {
      const catalogResult: AnalysisResult = {
        filesAnalyzed: RULE_CATALOG.length,
        findings: RULE_CATALOG.map((descriptor, idx) => ({
          rule: descriptor.id,
          severity: descriptor.severity,
          file: `tests/rule-${idx + 1}.test.ts`,
          line: idx + 1,
          column: 1,
          message: `Synthetic finding for ${descriptor.id}.`,
          hint: 'Fix the test defect.',
        })),
      };

      const parsed = JSON.parse(renderSarif(catalogResult)) as SarifLog;
      expect(parsed.runs[0]?.tool.driver.version).toBe('1.11.0');
      expect(validateSarifCompliance(parsed).valid).toBe(true);

      const driverRules = parsed.runs[0]?.tool.driver.rules ?? [];
      expect(driverRules).toHaveLength(RULE_CATALOG.length);

      expect.hasAssertions();
      for (const rule of driverRules) {
        expect(rule.shortDescription.text).not.toContain('Test quality rule:');
      }
    });

    it('serializes mutable-clock-without-fake-timers with OASIS SARIF v2.1.0 schema compliance', () => {
      const fixtureFile = path.join(tmpDir, 'mutable-clock.test.ts');
      fs.writeFileSync(
        fixtureFile,
        `describe('clock defects', () => {
          it('reads performance.now and Date.now without fake timers', () => {
            expect(performance.now()).toBeLessThan(100);
            if (Date.now() > deadline) {
              throw new Error('expired');
            }
          });
          it('respects fake-timer setup', () => {
            vi.useFakeTimers();
            expect(Date.now()).toBe(0);
          });
        });`,
        'utf8',
      );

      const cliResult = runCli(
        [
          '--files',
          fixtureFile,
          '--only-rules',
          'mutable-clock-without-fake-timers',
          '--format',
          'sarif',
          '--fail-on',
          'p2',
        ],
        { writeStdout: false },
      );
      expect(cliResult.exitCode).toBe(1);

      const parsed = JSON.parse(cliResult.outputText) as SarifLog;
      expect(validateSarifCompliance(parsed).valid).toBe(true);

      const driverRules = parsed.runs[0]?.tool.driver.rules ?? [];
      expect(driverRules).toHaveLength(1);
      expect(driverRules[0]?.id).toBe('mutable-clock-without-fake-timers');
      expect(driverRules[0]?.defaultConfiguration.level).toBe('warning');
      expect(driverRules[0]?.shortDescription.text).not.toContain('Test quality rule:');
      expect(parsed.runs[0]?.results).toHaveLength(2);
    });

    it('serializes unawaited-testing-library-async with OASIS SARIF v2.1.0 schema compliance', () => {
      const fixtureFile = path.join(tmpDir, 'tl-async.test.ts');
      fs.writeFileSync(
        fixtureFile,
        `describe('testing library async', () => {
          it('forgets await on waitFor and findByText', async () => {
            waitFor(() => expect(ready).toBe(true));
            expect(screen.findByText('Done')).toBeTruthy();
          });
        });`,
        'utf8',
      );

      const cliResult = runCli(
        ['--files', fixtureFile, '--only-rules', 'unawaited-testing-library-async', '--format', 'sarif'],
        { writeStdout: false },
      );
      expect(cliResult.exitCode).toBe(1);

      const parsed = JSON.parse(cliResult.outputText) as SarifLog;
      expect(validateSarifCompliance(parsed).valid).toBe(true);
      const driverRules = parsed.runs[0]?.tool.driver.rules ?? [];
      expect(driverRules).toHaveLength(1);
      expect(driverRules[0]?.id).toBe('unawaited-testing-library-async');
      expect(driverRules[0]?.defaultConfiguration.level).toBe('error');
      expect(parsed.runs[0]?.results).toHaveLength(2);
    });

    it('serializes broad-error-assertion and unverified-loop-assertion with OASIS SARIF v2.1.0 schema compliance', () => {
      const fixtureFile = path.join(tmpDir, 'broad-and-loop.test.ts');
      fs.writeFileSync(
        fixtureFile,
        `describe('rules 27 and 28', () => {
          it('uses broad throw matcher', () => {
            expect(() => parseInput('')).toThrow();
          });
          it('only asserts inside unguarded loop', () => {
            for (const item of fetchItems()) {
              expect(item.valid).toBe(true);
            }
          });
        });`,
        'utf8',
      );

      const cliResult = runCli(
        [
          '--files',
          fixtureFile,
          '--only-rules',
          'broad-error-assertion,unverified-loop-assertion',
          '--format',
          'sarif',
          '--fail-on',
          'p2',
        ],
        { writeStdout: false },
      );
      expect(cliResult.exitCode).toBe(1);

      const parsed = JSON.parse(cliResult.outputText) as SarifLog;
      expect(validateSarifCompliance(parsed).valid).toBe(true);
      const driverRules = parsed.runs[0]?.tool.driver.rules ?? [];
      expect(driverRules).toHaveLength(2);
      expect(driverRules.some((r) => r.id === 'broad-error-assertion')).toBe(true);
      expect(driverRules.some((r) => r.id === 'unverified-loop-assertion')).toBe(true);
      expect.hasAssertions();
      for (const rule of driverRules) {
        expect(rule.shortDescription.text).not.toContain('Test quality rule:');
        expect(rule.defaultConfiguration.level).toBe('warning');
      }
      expect(parsed.runs[0]?.results).toHaveLength(2);
    });

    it('serializes spy-not-restored with OASIS SARIF v2.1.0 schema compliance and respects --disable-rule', () => {
      const fixtureFile = path.join(tmpDir, 'spy-leak.test.ts');
      fs.writeFileSync(
        fixtureFile,
        `describe('rule 29 spy-not-restored', () => {
          it('leaks jest spy', () => {
            const spy = jest.spyOn(api, 'fetch').mockResolvedValue('ok');
            api.fetch();
            expect(spy).toHaveBeenCalledTimes(1);
          });
          it('leaks vitest spy', () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            console.warn('check');
            expect(warnSpy).toHaveBeenCalledWith('check');
          });
        });`,
        'utf8',
      );

      const cliResult = runCli(
        [
          '--files',
          fixtureFile,
          '--only-rules',
          'spy-not-restored',
          '--format',
          'sarif',
          '--fail-on',
          'p2',
        ],
        { writeStdout: false },
      );
      expect(cliResult.exitCode).toBe(1);

      const parsed = JSON.parse(cliResult.outputText) as SarifLog;
      expect(validateSarifCompliance(parsed).valid).toBe(true);
      const driverRules = parsed.runs[0]?.tool.driver.rules ?? [];
      expect(driverRules).toHaveLength(1);
      expect(driverRules[0]?.id).toBe('spy-not-restored');
      expect(driverRules[0]?.defaultConfiguration.level).toBe('warning');
      expect(driverRules[0]?.shortDescription.text).not.toContain('Test quality rule:');
      expect(parsed.runs[0]?.results).toHaveLength(2);
      expect(parsed.runs[0]?.results[0]?.locations[0]?.physicalLocation.region.startLine).toBe(3);
      expect(parsed.runs[0]?.results[1]?.locations[0]?.physicalLocation.region.startLine).toBe(8);

      const disabledResult = runCli(
        [
          '--files',
          fixtureFile,
          '--disable-rule',
          'spy-not-restored',
          '--format',
          'sarif',
          '--fail-on',
          'p2',
        ],
        { writeStdout: false },
      );
      expect(disabledResult.exitCode).toBe(0);
      const disabledParsed = JSON.parse(disabledResult.outputText) as SarifLog;
      expect(disabledParsed.runs[0]?.results).toHaveLength(0);
    });

    it('serializes uncleaned-global-env-mutation with OASIS SARIF v2.1.0 schema compliance and respects --disable-rule', () => {
      const fixtureFile = path.join(tmpDir, 'global-env-leak.test.ts');
      fs.writeFileSync(
        fixtureFile,
        `describe('rule 30 uncleaned-global-env-mutation', () => {
          it('leaks env mutation', () => {
            process.env.API_ENDPOINT = 'https://staging.example.test';
            expect(process.env.API_ENDPOINT).toContain('staging');
          });
          it('leaks globalThis and chdir', () => {
            globalThis.fetch = vi.fn();
            process.chdir('/tmp');
            expect(globalThis.fetch).toBeDefined();
          });
        });`,
        'utf8',
      );

      const cliResult = runCli(
        [
          '--files',
          fixtureFile,
          '--only-rules',
          'uncleaned-global-env-mutation',
          '--format',
          'sarif',
          '--fail-on',
          'p2',
        ],
        { writeStdout: false },
      );
      expect(cliResult.exitCode).toBe(1);

      const parsed = JSON.parse(cliResult.outputText) as SarifLog;
      expect(validateSarifCompliance(parsed).valid).toBe(true);
      const driverRules = parsed.runs[0]?.tool.driver.rules ?? [];
      expect(driverRules).toHaveLength(1);
      expect(driverRules[0]?.id).toBe('uncleaned-global-env-mutation');
      expect(driverRules[0]?.defaultConfiguration.level).toBe('warning');
      expect(driverRules[0]?.shortDescription.text).not.toContain('Test quality rule:');
      expect(parsed.runs[0]?.results).toHaveLength(3);
      expect(parsed.runs[0]?.results[0]?.locations[0]?.physicalLocation.region.startLine).toBe(3);
      expect(parsed.runs[0]?.results[1]?.locations[0]?.physicalLocation.region.startLine).toBe(7);
      expect(parsed.runs[0]?.results[2]?.locations[0]?.physicalLocation.region.startLine).toBe(8);

      const disabledResult = runCli(
        [
          '--files',
          fixtureFile,
          '--disable-rule',
          'uncleaned-global-env-mutation',
          '--format',
          'sarif',
          '--fail-on',
          'p2',
        ],
        { writeStdout: false },
      );
      expect(disabledResult.exitCode).toBe(0);
      const disabledParsed = JSON.parse(disabledResult.outputText) as SarifLog;
      expect(disabledParsed.runs[0]?.results).toHaveLength(0);
    });
  });
});

