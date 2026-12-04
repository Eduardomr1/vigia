import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  VigiaBaselineError,
  createBaseline,
  diffBaseline,
  loadBaseline,
  saveBaseline,
} from './baseline';
import type { Finding } from './types';

function makeFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    rule: 'no-assertion',
    severity: 'P1',
    file: 'tests/cart.test.ts',
    line: 4,
    column: 3,
    message: 'Test "adds item" contains no assertion.',
    hint: 'Add an expect.',
    ...overrides,
  };
}

describe('baseline ratchet engine', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vigia-baseline-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('produces deterministic fingerprints tolerant to line shifts when source text is supplied', () => {
    const file = path.join(tmpDir, 'tests', 'cart.test.ts');
    const sourceV1 = [
      "describe('cart', () => {",
      "  it('adds item', () => {",
      '    const total = 1;',
      '  });',
      '});',
    ].join('\n');

    const findingV1 = makeFinding({ file, line: 2 });
    const baseline = createBaseline([findingV1], {
      baseDir: tmpDir,
      sources: new Map([[file, sourceV1]]),
      generatedAt: '2026-12-03T12:00:00.000Z',
    });

    expect(baseline.version).toBe(1);
    expect(baseline.generatedAt).toBe('2026-12-03T12:00:00.000Z');
    expect(baseline.entries).toHaveLength(1);
    expect(baseline.entries[0]?.file).toBe('tests/cart.test.ts');

    // Insert 3 unrelated lines above the offending test
    const sourceV2 = [
      '// added header comment',
      'import { helper } from "./helper";',
      '',
      ...sourceV1.split('\n'),
    ].join('\n');

    const findingV2 = makeFinding({ file, line: 5 });
    const diff = diffBaseline([findingV2], baseline, {
      baseDir: tmpDir,
      sources: new Map([[file, sourceV2]]),
    });

    expect(diff.newFindings).toEqual([]);
    expect(diff.suppressedFindings).toHaveLength(1);
    expect(diff.resolvedCount).toBe(0);
    expect(diff.baselineTotal).toBe(1);
  });

  it('disambiguates identical lines in the same file by occurrence index', () => {
    const file = 'tests/dups.test.ts';
    const source = [
      "it.skip('first', () => { expect(1).toBe(1); });",
      "it.skip('first', () => { expect(1).toBe(1); });",
    ].join('\n');
    const f1 = makeFinding({ file, rule: 'skipped-test', severity: 'P3', line: 1 });
    const f2 = makeFinding({ file, rule: 'skipped-test', severity: 'P3', line: 2 });

    const baseline = createBaseline([f1, f2], {
      sources: new Map([[file, source]]),
      generatedAt: '2026-12-03T12:00:00.000Z',
    });

    expect(baseline.entries).toHaveLength(2);
    expect(baseline.entries[0]?.fingerprint).not.toBe(baseline.entries[1]?.fingerprint);

    const f3 = makeFinding({ file, rule: 'skipped-test', severity: 'P3', line: 3 });
    const diff = diffBaseline([f1, f2, f3], baseline, {
      sources: new Map([[file, `${source}\n${"it.skip('first', () => { expect(1).toBe(1); });"}`]]),
    });

    expect(diff.suppressedFindings).toHaveLength(2);
    expect(diff.newFindings).toEqual([f3]);
  });

  it('reports resolved baseline entries when legacy findings are fixed', () => {
    const f1 = makeFinding({ line: 10, message: 'Test "a" contains no assertion.' });
    const f2 = makeFinding({ line: 20, message: 'Test "b" contains no assertion.' });

    const baseline = createBaseline([f1, f2], { generatedAt: '2026-12-03T12:00:00.000Z' });
    const fNew = makeFinding({
      line: 30,
      rule: 'tautology',
      message: 'expect(true) compared against itself.',
    });

    const diff = diffBaseline([f1, fNew], baseline);
    expect(diff.suppressedFindings).toEqual([f1]);
    expect(diff.newFindings).toEqual([fNew]);
    expect(diff.resolvedCount).toBe(1);
    expect(diff.baselineTotal).toBe(2);
  });

  it('persists and reloads baseline files and rejects malformed schemas', () => {
    const baselinePath = path.join(tmpDir, '.vigia', 'baseline.json');
    const baseline = createBaseline([makeFinding()], {
      generatedAt: '2026-12-03T12:00:00.000Z',
    });

    saveBaseline(baselinePath, baseline);
    const loaded = loadBaseline(baselinePath);
    expect(loaded).toEqual(baseline);

    expect(() => loadBaseline(path.join(tmpDir, 'missing.json'))).toThrow(VigiaBaselineError);

    const invalidJsonPath = path.join(tmpDir, 'bad.json');
    fs.writeFileSync(invalidJsonPath, '{bad', 'utf8');
    expect(() => loadBaseline(invalidJsonPath)).toThrow(VigiaBaselineError);

    const wrongVersionPath = path.join(tmpDir, 'v2.json');
    fs.writeFileSync(
      wrongVersionPath,
      JSON.stringify({ version: 2, generatedAt: '2026-12-03T00:00:00.000Z', entries: [] }),
      'utf8',
    );
    expect(() => loadBaseline(wrongVersionPath)).toThrow(VigiaBaselineError);

    const badEntryPath = path.join(tmpDir, 'bad-entry.json');
    fs.writeFileSync(
      badEntryPath,
      JSON.stringify({
        version: 1,
        generatedAt: '2026-12-03T00:00:00.000Z',
        entries: [{ fingerprint: 123 }],
      }),
      'utf8',
    );
    expect(() => loadBaseline(badEntryPath)).toThrow(VigiaBaselineError);

    const arrayRootPath = path.join(tmpDir, 'array.json');
    fs.writeFileSync(arrayRootPath, '[]', 'utf8');
    expect(() => loadBaseline(arrayRootPath)).toThrow(VigiaBaselineError);

    const missingTsPath = path.join(tmpDir, 'no-ts.json');
    fs.writeFileSync(missingTsPath, JSON.stringify({ version: 1, entries: [] }), 'utf8');
    expect(() => loadBaseline(missingTsPath)).toThrow(VigiaBaselineError);

    const nonArrayEntriesPath = path.join(tmpDir, 'bad-entries.json');
    fs.writeFileSync(
      nonArrayEntriesPath,
      JSON.stringify({ version: 1, generatedAt: '2026-12-03T00:00:00.000Z', entries: {} }),
      'utf8',
    );
    expect(() => loadBaseline(nonArrayEntriesPath)).toThrow(VigiaBaselineError);

    const nullEntryPath = path.join(tmpDir, 'null-entry.json');
    fs.writeFileSync(
      nullEntryPath,
      JSON.stringify({ version: 1, generatedAt: '2026-12-03T00:00:00.000Z', entries: [null] }),
      'utf8',
    );
    expect(() => loadBaseline(nullEntryPath)).toThrow(VigiaBaselineError);
  });
});
