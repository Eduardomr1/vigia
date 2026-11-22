import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { analyzeFiles, collectTestFiles, isFlowFile, isTestFile } from './analyze';
import { getRuleById } from './rules';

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
    expect(result.findings).toHaveLength(2);
    expect(result.findings.some((f) => f.rule === 'swallowed-assertion-error')).toBe(true);
    expect(result.findings.some((f) => f.rule === 'async-callback-in-sync-iterator')).toBe(true);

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
    expect(result.findings).toHaveLength(2);
    expect(result.findings.some((f) => f.rule === 'non-deterministic-test-input')).toBe(true);
    expect(result.findings.some((f) => f.rule === 'shared-mutable-test-state')).toBe(true);

    const stateRule = getRuleById('shared-mutable-test-state');
    expect(stateRule).toBeDefined();
    const filtered = analyzeFiles([a, b], { rules: stateRule ? [stateRule] : [] });
    expect(filtered.findings).toHaveLength(1);
    expect(filtered.findings[0]?.rule).toBe('shared-mutable-test-state');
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
