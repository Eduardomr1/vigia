/**
 * Test suite health score and grading engine for Vigía.
 *
 * Translates raw P1/P2/P3 findings into a deterministic 0-100 health score,
 * letter grade (A-F), clean-file ratio, and per-file risk ranking so CI gates
 * can enforce `--min-score` budgets alongside severity thresholds.
 */

import type { AnalysisResult, Finding, Severity } from './types';

export type HealthGrade = 'A' | 'B' | 'C' | 'D' | 'F';

export interface ScoreWeights {
  readonly P1: number;
  readonly P2: number;
  readonly P3: number;
}

export interface ScoreOptions {
  readonly weights?: Partial<ScoreWeights>;
}

export interface SeverityCounts {
  readonly P1: number;
  readonly P2: number;
  readonly P3: number;
}

export interface FileHealthScore {
  readonly file: string;
  readonly score: number;
  readonly grade: HealthGrade;
  readonly penalty: number;
  readonly counts: SeverityCounts;
}

export interface SuiteHealthScore {
  readonly score: number;
  readonly grade: HealthGrade;
  readonly filesAnalyzed: number;
  readonly cleanFiles: number;
  readonly cleanFileRatio: number;
  readonly penalty: number;
  readonly counts: SeverityCounts;
  readonly perFile: readonly FileHealthScore[];
}

export const DEFAULT_SCORE_WEIGHTS: Readonly<ScoreWeights> = Object.freeze({
  P1: 15,
  P2: 5,
  P3: 1,
});

function resolveWeight(value: number | undefined, fallback: number, label: Severity): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`Score weight for ${label} must be a non-negative finite number.`);
  }
  return value;
}

function resolveWeights(custom?: Partial<ScoreWeights>): ScoreWeights {
  return {
    P1: resolveWeight(custom?.P1, DEFAULT_SCORE_WEIGHTS.P1, 'P1'),
    P2: resolveWeight(custom?.P2, DEFAULT_SCORE_WEIGHTS.P2, 'P2'),
    P3: resolveWeight(custom?.P3, DEFAULT_SCORE_WEIGHTS.P3, 'P3'),
  };
}

function tallySeverities(findings: readonly Finding[]): SeverityCounts {
  let P1 = 0;
  let P2 = 0;
  let P3 = 0;
  for (const f of findings) {
    if (f.severity === 'P1') P1 += 1;
    else if (f.severity === 'P2') P2 += 1;
    else P3 += 1;
  }
  return { P1, P2, P3 };
}

function penaltyFor(counts: SeverityCounts, weights: ScoreWeights): number {
  return counts.P1 * weights.P1 + counts.P2 * weights.P2 + counts.P3 * weights.P3;
}

function clampScore(raw: number): number {
  return Math.max(0, Math.min(100, Math.round(raw * 100) / 100));
}

/**
 * Maps a numeric 0-100 health score to a letter grade.
 */
export function gradeFromScore(score: number): HealthGrade {
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 70) return 'C';
  if (score >= 60) return 'D';
  return 'F';
}

/**
 * Computes the overall and per-file health score for a Vigía analysis result.
 *
 * When multiple files are analyzed, the suite penalty is normalized gently by
 * `sqrt(filesAnalyzed)` so large repositories with a single minor finding are
 * not penalized identically to a single-file suite, while P1 blockers still
 * drop the score sharply.
 */
export function computeSuiteHealthScore(
  result: AnalysisResult,
  options: ScoreOptions = {},
): SuiteHealthScore {
  const weights = resolveWeights(options.weights);
  const counts = tallySeverities(result.findings);
  const totalPenalty = penaltyFor(counts, weights);

  const byFile = new Map<string, Finding[]>();
  for (const f of result.findings) {
    const normalized = f.file.replace(/\\/g, '/');
    const bucket = byFile.get(normalized);
    if (bucket) {
      bucket.push(f);
    } else {
      byFile.set(normalized, [f]);
    }
  }

  const perFile: FileHealthScore[] = [];
  for (const [file, fileFindings] of byFile.entries()) {
    const fileCounts = tallySeverities(fileFindings);
    const filePenalty = penaltyFor(fileCounts, weights);
    const fileScore = clampScore(100 - filePenalty);
    perFile.push({
      file,
      score: fileScore,
      grade: gradeFromScore(fileScore),
      penalty: filePenalty,
      counts: fileCounts,
    });
  }

  perFile.sort((a, b) => a.score - b.score || b.penalty - a.penalty || a.file.localeCompare(b.file));

  const filesAnalyzed = Math.max(0, Math.floor(result.filesAnalyzed));
  const filesWithFindings = byFile.size;
  const cleanFiles = Math.max(0, filesAnalyzed - filesWithFindings);
  const cleanFileRatio =
    filesAnalyzed > 0 ? Math.round((cleanFiles / filesAnalyzed) * 10000) / 10000 : 1;

  const scale = filesAnalyzed > 1 ? Math.sqrt(filesAnalyzed) : 1;
  const effectivePenalty = totalPenalty / scale;
  const score = clampScore(100 - effectivePenalty);

  return {
    score,
    grade: gradeFromScore(score),
    filesAnalyzed,
    cleanFiles,
    cleanFileRatio,
    penalty: totalPenalty,
    counts,
    perFile,
  };
}

/**
 * Formats a compact one-line summary suitable for CLI banners and PR comments.
 */
export function formatHealthBadge(health: SuiteHealthScore): string {
  const pct = Math.round(health.cleanFileRatio * 100);
  return `Health Score: ${health.score}/100 (Grade ${health.grade}) · ${health.cleanFiles}/${health.filesAnalyzed} clean files (${pct}%)`;
}
