import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  VigiaConfigError,
  applySeverityOverrides,
  discoverConfigPath,
  globToRegExp,
  loadConfig,
  matchesAnyGlob,
  resolveRulePolicy,
  validateConfig,
} from './config';
import { RULE_CATALOG, getRuleById } from './rules';
import type { Finding } from './types';

describe('validateConfig', () => {
  it('accepts valid config fields and normalizes severities', () => {
    const config = validateConfig({
      rules: {
        'no-assertion': true,
        'skipped-test': 'off',
        'conditional-assertion': 'p1',
        'duplicate-test-title': false,
        'orphan-negative-assertion': 'P3',
      },
      ignore: ['**/fixtures/**', 'legacy/*.test.ts'],
      assertionHelpers: ['assertValidOrder', 'testUtils.verifyPayload'],
      sourceRoot: 'src',
      failOn: 'p2',
      maxFindings: 5,
      quiet: true,
      baseline: '.vigia-baseline.json',
    });

    expect(config).toEqual({
      rules: {
        'no-assertion': true,
        'skipped-test': 'off',
        'conditional-assertion': 'P1',
        'duplicate-test-title': false,
        'orphan-negative-assertion': 'P3',
      },
      ignore: ['**/fixtures/**', 'legacy/*.test.ts'],
      assertionHelpers: ['assertValidOrder', 'testUtils.verifyPayload'],
      sourceRoot: 'src',
      failOn: 'P2',
      maxFindings: 5,
      quiet: true,
      baseline: '.vigia-baseline.json',
    });
  });

  it('rejects non-object roots and invalid field types', () => {
    expect(() => validateConfig(null)).toThrow(VigiaConfigError);
    expect(() => validateConfig([])).toThrow(VigiaConfigError);
    expect(() => validateConfig({ rules: 'invalid' })).toThrow(VigiaConfigError);
    expect(() => validateConfig({ rules: { '': true } })).toThrow(VigiaConfigError);
    expect(() => validateConfig({ rules: { 'no-assertion': 'P9' } })).toThrow(VigiaConfigError);
    expect(() => validateConfig({ ignore: [123] })).toThrow(VigiaConfigError);
    expect(() => validateConfig({ ignore: [''] })).toThrow(VigiaConfigError);
    expect(() => validateConfig({ assertionHelpers: 'assertOk' })).toThrow(VigiaConfigError);
    expect(() => validateConfig({ assertionHelpers: ['   '] })).toThrow(VigiaConfigError);
    expect(() => validateConfig({ sourceRoot: '' })).toThrow(VigiaConfigError);
    expect(() => validateConfig({ failOn: 'P9' })).toThrow(VigiaConfigError);
    expect(() => validateConfig({ maxFindings: -1 })).toThrow(VigiaConfigError);
    expect(() => validateConfig({ maxFindings: 1.5 })).toThrow(VigiaConfigError);
    expect(() => validateConfig({ quiet: 'yes' })).toThrow(VigiaConfigError);
    expect(() => validateConfig({ baseline: '' })).toThrow(VigiaConfigError);
  });
});

describe('discoverConfigPath & loadConfig', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vigia-config-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('discovers .vigiarc.json in ancestor directories with priority over package.json', () => {
    const nested = path.join(tmpDir, 'packages', 'web', 'src');
    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, '.vigiarc.json'),
      JSON.stringify({ failOn: 'P2', rules: { 'skipped-test': 'off' } }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(tmpDir, 'package.json'),
      JSON.stringify({ name: 'demo', vigia: { quiet: true } }),
      'utf8',
    );

    const discovered = discoverConfigPath(nested);
    expect(discovered).toBe(path.join(tmpDir, '.vigiarc.json'));

    const loaded = loadConfig({ cwd: nested });
    expect(loaded.configPath).toBe(path.join(tmpDir, '.vigiarc.json'));
    expect(loaded.config.failOn).toBe('P2');
    expect(loaded.config.rules?.['skipped-test']).toBe('off');
  });

  it('falls back to vigia.config.json and package.json#vigia', () => {
    const subA = path.join(tmpDir, 'a');
    fs.mkdirSync(subA, { recursive: true });
    fs.writeFileSync(
      path.join(subA, 'vigia.config.json'),
      JSON.stringify({ ignore: ['**/generated/**'] }),
      'utf8',
    );
    expect(loadConfig({ cwd: subA }).config.ignore).toEqual(['**/generated/**']);

    const subB = path.join(tmpDir, 'b');
    fs.mkdirSync(subB, { recursive: true });
    fs.writeFileSync(
      path.join(subB, 'package.json'),
      JSON.stringify({ name: 'pkg-b', vigia: { sourceRoot: 'app', quiet: true } }),
      'utf8',
    );
    const loadedPkg = loadConfig({ cwd: subB });
    expect(loadedPkg.configPath).toBe(path.join(subB, 'package.json'));
    expect(loadedPkg.config).toEqual({ sourceRoot: 'app', quiet: true });
  });

  it('returns empty config when no config file exists in isolated directory', () => {
    const isolated = path.join(tmpDir, 'empty');
    fs.mkdirSync(isolated, { recursive: true });
    const loaded = loadConfig({ cwd: isolated });
    expect(loaded.config).toEqual({});
    expect(loaded.configPath).toBeUndefined();
  });

  it('throws VigiaConfigError on missing explicit path, invalid JSON, or missing package.json#vigia', () => {
    expect(() => loadConfig({ configPath: path.join(tmpDir, 'missing.json') })).toThrow(
      VigiaConfigError,
    );

    const badJson = path.join(tmpDir, 'bad.json');
    fs.writeFileSync(badJson, '{ invalid json', 'utf8');
    expect(() => loadConfig({ configPath: badJson })).toThrow(VigiaConfigError);

    const pkgNoVigia = path.join(tmpDir, 'package.json');
    fs.writeFileSync(pkgNoVigia, JSON.stringify({ name: 'no-vigia' }), 'utf8');
    expect(() => loadConfig({ configPath: pkgNoVigia })).toThrow(VigiaConfigError);
  });
});

describe('globToRegExp & matchesAnyGlob', () => {
  it('matches nested double-star, single-star, and question-mark globs cross-platform', () => {
    expect(globToRegExp('**/fixtures/*.test.ts').test('src/fixtures/a.test.ts')).toBe(true);
    expect(globToRegExp('**/fixtures/*.test.ts').test('fixtures/a.test.ts')).toBe(true);
    expect(globToRegExp('src/e2e/?.test.ts').test('src/e2e/a.test.ts')).toBe(true);
    expect(globToRegExp('src/e2e/?.test.ts').test('src/e2e/ab.test.ts')).toBe(false);

    expect(matchesAnyGlob('C:\\repo\\tests\\fixtures\\legacy.test.ts', ['**/fixtures/**'])).toBe(
      true,
    );
    expect(matchesAnyGlob('tests/unit/auth.test.ts', ['**/fixtures/**', 'e2e/**'])).toBe(false);
    expect(matchesAnyGlob('tests/unit/auth.test.ts', [])).toBe(false);
  });

  it('evaluates relative paths against rootDir', () => {
    const root = path.join(os.tmpdir(), 'vigia-glob-root');
    const target = path.join(root, 'e2e', 'smoke.spec.ts');
    expect(matchesAnyGlob(target, ['e2e/*.spec.ts'], root)).toBe(true);
    expect(matchesAnyGlob(target, ['unit/*.spec.ts'], root)).toBe(false);
  });
});

describe('resolveRulePolicy & applySeverityOverrides', () => {
  it('disables rules, applies severity overrides, and respects CLI enable/disable/only flags', () => {
    const policy = resolveRulePolicy(
      {
        rules: {
          'skipped-test': 'off',
          'conditional-assertion': 'P1',
          'duplicate-test-title': false,
          'orphan-negative-assertion': 'P2',
          'non-existent-rule': 'off',
        },
      },
      {
        enableRules: ['skipped-test'],
        disableRules: ['tautology'],
      },
    );

    expect(policy.disabledRules.has('skipped-test')).toBe(false);
    expect(policy.disabledRules.has('duplicate-test-title')).toBe(true);
    expect(policy.disabledRules.has('tautology')).toBe(true);
    expect(policy.severityOverrides.get('conditional-assertion')).toBe('P1');
    expect(policy.severityOverrides.get('orphan-negative-assertion')).toBe('P2');
    expect(policy.unknownRules).toEqual(['non-existent-rule']);

    const tautologyRule = getRuleById('tautology');
    const skippedRule = getRuleById('skipped-test');
    expect(tautologyRule).toBeDefined();
    expect(skippedRule).toBeDefined();
    expect(policy.activeRules).not.toContain(tautologyRule);
    expect(policy.activeRules).toContain(skippedRule);
    expect(policy.activeRules).toHaveLength(RULE_CATALOG.length - 2);
  });

  it('restricts active rules when onlyRules is supplied', () => {
    const policy = resolveRulePolicy({}, { onlyRules: ['no-assertion', 'tautology'] });
    expect(policy.activeRules).toHaveLength(2);
    expect(policy.activeRules).toContain(getRuleById('no-assertion'));
    expect(policy.activeRules).toContain(getRuleById('tautology'));
    expect(policy.disabledRules.has('skipped-test')).toBe(true);
  });

  it('overrides finding severities without mutating original findings', () => {
    const original: Finding[] = [
      {
        rule: 'conditional-assertion',
        severity: 'P2',
        file: 'a.test.ts',
        line: 5,
        column: 3,
        message: 'msg',
        hint: 'hint',
      },
      {
        rule: 'no-assertion',
        severity: 'P1',
        file: 'a.test.ts',
        line: 10,
        column: 3,
        message: 'msg2',
        hint: 'hint2',
      },
    ];

    const overrides = new Map([['conditional-assertion', 'P1' as const]]);
    const updated = applySeverityOverrides(original, overrides);

    expect(updated[0]?.severity).toBe('P1');
    expect(updated[1]?.severity).toBe('P1');
    expect(original[0]?.severity).toBe('P2');
  });

  it('validates minScore range 0..100 in validateConfig', () => {
    expect(validateConfig({ minScore: 85 }).minScore).toBe(85);
    expect(validateConfig({ minScore: 0 }).minScore).toBe(0);
    expect(validateConfig({ minScore: 100 }).minScore).toBe(100);
    expect(() => validateConfig({ minScore: -1 })).toThrow(VigiaConfigError);
    expect(() => validateConfig({ minScore: 101 })).toThrow(VigiaConfigError);
    expect(() => validateConfig({ minScore: '90' })).toThrow(VigiaConfigError);
  });
});
