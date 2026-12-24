import {
  DEFAULT_SCORE_WEIGHTS,
  computeSuiteHealthScore,
  formatHealthBadge,
  gradeFromScore,
} from './score';
import type { Finding } from './types';

function makeFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    rule: 'no-assertion',
    severity: 'P1',
    file: 'src/app.test.ts',
    line: 10,
    column: 3,
    message: 'Test has no assertion.',
    hint: 'Add an expect call.',
    ...overrides,
  };
}

describe('gradeFromScore', () => {
  it('maps exact boundary scores to letter grades A through F', () => {
    expect(gradeFromScore(100)).toBe('A');
    expect(gradeFromScore(90)).toBe('A');
    expect(gradeFromScore(89.99)).toBe('B');
    expect(gradeFromScore(80)).toBe('B');
    expect(gradeFromScore(79.99)).toBe('C');
    expect(gradeFromScore(70)).toBe('C');
    expect(gradeFromScore(69.99)).toBe('D');
    expect(gradeFromScore(60)).toBe('D');
    expect(gradeFromScore(59.99)).toBe('F');
    expect(gradeFromScore(0)).toBe('F');
  });
});

describe('computeSuiteHealthScore', () => {
  it('returns 100 (Grade A) and clean ratio 1 when there are no findings', () => {
    const health = computeSuiteHealthScore({ findings: [], filesAnalyzed: 5 });
    expect(health.score).toBe(100);
    expect(health.grade).toBe('A');
    expect(health.cleanFiles).toBe(5);
    expect(health.cleanFileRatio).toBe(1);
    expect(health.penalty).toBe(0);
    expect(health.counts).toEqual({ P1: 0, P2: 0, P3: 0 });
    expect(health.perFile).toEqual([]);
  });

  it('handles zero analyzed files gracefully', () => {
    const health = computeSuiteHealthScore({ findings: [], filesAnalyzed: 0 });
    expect(health.score).toBe(100);
    expect(health.grade).toBe('A');
    expect(health.cleanFiles).toBe(0);
    expect(health.cleanFileRatio).toBe(1);
  });

  it('applies default P1/P2/P3 weights on a single-file suite without scaling distortion', () => {
    const health = computeSuiteHealthScore({
      filesAnalyzed: 1,
      findings: [
        makeFinding({ severity: 'P1' }),
        makeFinding({ severity: 'P2', rule: 'weak-mock-call-assertion' }),
        makeFinding({ severity: 'P3', rule: 'skipped-test' }),
      ],
    });
    const expectedPenalty =
      DEFAULT_SCORE_WEIGHTS.P1 + DEFAULT_SCORE_WEIGHTS.P2 + DEFAULT_SCORE_WEIGHTS.P3;
    expect(health.penalty).toBe(expectedPenalty);
    expect(health.score).toBe(100 - expectedPenalty);
    expect(health.grade).toBe('C');
    expect(health.cleanFiles).toBe(0);
    expect(health.cleanFileRatio).toBe(0);
  });

  it('normalizes suite penalty by sqrt(filesAnalyzed) and ranks worst files first', () => {
    const health = computeSuiteHealthScore({
      filesAnalyzed: 4,
      findings: [
        makeFinding({ file: 'src\\bad.test.ts', severity: 'P1' }),
        makeFinding({ file: 'src/bad.test.ts', severity: 'P1' }),
        makeFinding({ file: 'src/warn.test.ts', severity: 'P2' }),
      ],
    });

    // Total raw penalty = 35, sqrt(4) = 2 -> effective penalty = 17.5 -> score = 82.5 (B)
    expect(health.penalty).toBe(35);
    expect(health.score).toBe(82.5);
    expect(health.grade).toBe('B');
    expect(health.cleanFiles).toBe(2);
    expect(health.cleanFileRatio).toBe(0.5);
    expect(health.perFile).toHaveLength(2);
    expect(health.perFile[0]?.file).toBe('src/bad.test.ts');
    expect(health.perFile[0]?.score).toBe(70);
    expect(health.perFile[0]?.grade).toBe('C');
    expect(health.perFile[1]?.file).toBe('src/warn.test.ts');
    expect(health.perFile[1]?.score).toBe(95);
    expect(health.perFile[1]?.grade).toBe('A');
  });

  it('clamps extreme penalties at 0 (Grade F)', () => {
    const findings = Array.from({ length: 12 }, (_, idx) =>
      makeFinding({ line: idx + 1, severity: 'P1' }),
    );
    const health = computeSuiteHealthScore({ filesAnalyzed: 1, findings });
    expect(health.score).toBe(0);
    expect(health.grade).toBe('F');
    expect(health.perFile[0]?.score).toBe(0);
  });

  it('supports custom weights and rejects negative or non-finite weights', () => {
    const health = computeSuiteHealthScore(
      { filesAnalyzed: 1, findings: [makeFinding({ severity: 'P2' })] },
      { weights: { P2: 20 } },
    );
    expect(health.score).toBe(80);
    expect(health.grade).toBe('B');

    expect(() =>
      computeSuiteHealthScore({ filesAnalyzed: 1, findings: [] }, { weights: { P1: -1 } }),
    ).toThrow(RangeError);
    expect(() =>
      computeSuiteHealthScore({ filesAnalyzed: 1, findings: [] }, { weights: { P3: Number.NaN } }),
    ).toThrow(RangeError);
  });
});

describe('formatHealthBadge', () => {
  it('renders a concise single-line health summary', () => {
    const health = computeSuiteHealthScore({
      filesAnalyzed: 4,
      findings: [makeFinding({ file: 'src/a.test.ts', severity: 'P2' })],
    });
    expect(formatHealthBadge(health)).toBe(
      'Health Score: 97.5/100 (Grade A) · 3/4 clean files (75%)',
    );
  });
});
