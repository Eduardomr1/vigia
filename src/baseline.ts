/**
 * Baseline ratchet engine for Vigía.
 *
 * Generates deterministic SHA-256 fingerprints for existing findings so teams
 * adopting Vigía on legacy suites can fail CI only on newly introduced test
 * defects while tracking pay-down of existing debt.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import type { Finding, Severity } from './types';

export interface BaselineEntry {
  readonly fingerprint: string;
  readonly rule: string;
  readonly file: string;
  readonly severity: Severity;
  readonly line: number;
}

export interface VigiaBaseline {
  readonly version: 1;
  readonly generatedAt: string;
  readonly entries: readonly BaselineEntry[];
}

export interface BaselineOptions {
  readonly baseDir?: string;
  readonly sources?: ReadonlyMap<string, string>;
  readonly generatedAt?: string;
}

export interface BaselineDiffResult {
  readonly newFindings: readonly Finding[];
  readonly suppressedFindings: readonly Finding[];
  readonly resolvedCount: number;
  readonly baselineTotal: number;
}

export class VigiaBaselineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VigiaBaselineError';
  }
}

function normalizeRelativeFile(file: string, baseDir?: string): string {
  const raw = baseDir ? path.relative(path.resolve(baseDir), path.resolve(file)) : file;
  return raw.replace(/\\/g, '/').replace(/^\.\//, '');
}

function extractLineSnippet(
  finding: Finding,
  sources?: ReadonlyMap<string, string>,
): string {
  const source = sources?.get(finding.file);
  if (source !== undefined) {
    const lines = source.split(/\r?\n/);
    const target = lines[finding.line - 1];
    if (target !== undefined) {
      const normalized = target.trim().replace(/\s+/g, ' ');
      if (normalized.length > 0) {
        return normalized;
      }
    }
  }
  return finding.message.trim().replace(/\s+/g, ' ');
}

interface FingerprintedFinding {
  readonly finding: Finding;
  readonly entry: BaselineEntry;
}

function fingerprintFindings(
  findings: readonly Finding[],
  options: BaselineOptions = {},
): FingerprintedFinding[] {
  const occurrenceCounters = new Map<string, number>();

  return findings.map((f) => {
    const relFile = normalizeRelativeFile(f.file, options.baseDir);
    const snippet = extractLineSnippet(f, options.sources);
    const baseKey = `${relFile}|${f.rule}|${snippet}`;
    const occurrence = occurrenceCounters.get(baseKey) ?? 0;
    occurrenceCounters.set(baseKey, occurrence + 1);

    const fingerprint = crypto
      .createHash('sha256')
      .update(`${baseKey}|#${occurrence}`)
      .digest('hex')
      .slice(0, 16);

    return {
      finding: f,
      entry: {
        fingerprint,
        rule: f.rule,
        file: relFile,
        severity: f.severity,
        line: f.line,
      },
    };
  });
}

/**
 * Builds a deterministic baseline snapshot from current analysis findings.
 */
export function createBaseline(
  findings: readonly Finding[],
  options: BaselineOptions = {},
): VigiaBaseline {
  const entries = fingerprintFindings(findings, options)
    .map((item) => item.entry)
    .sort(
      (a, b) =>
        a.file.localeCompare(b.file) ||
        a.line - b.line ||
        a.rule.localeCompare(b.rule) ||
        a.fingerprint.localeCompare(b.fingerprint),
    );

  return {
    version: 1,
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    entries,
  };
}

/**
 * Loads and validates a `vigia-baseline.json` file from disk.
 */
export function loadBaseline(filePath: string): VigiaBaseline {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new VigiaBaselineError(`Baseline file not found: ${resolved}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'));
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new VigiaBaselineError(`Failed to parse baseline JSON in ${resolved}: ${detail}`);
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new VigiaBaselineError(`Baseline in ${resolved} must be a JSON object.`);
  }

  const record = parsed as Record<string, unknown>;
  if (record.version !== 1) {
    throw new VigiaBaselineError(`Unsupported baseline version in ${resolved}: expected 1.`);
  }
  if (typeof record.generatedAt !== 'string') {
    throw new VigiaBaselineError(`Baseline in ${resolved} must include a "generatedAt" timestamp.`);
  }
  if (!Array.isArray(record.entries)) {
    throw new VigiaBaselineError(`Baseline in ${resolved} must include an "entries" array.`);
  }

  const entries: BaselineEntry[] = [];
  for (const item of record.entries) {
    if (typeof item !== 'object' || item === null) {
      throw new VigiaBaselineError(`Invalid baseline entry in ${resolved}.`);
    }
    const entry = item as Record<string, unknown>;
    if (
      typeof entry.fingerprint !== 'string' ||
      typeof entry.rule !== 'string' ||
      typeof entry.file !== 'string' ||
      (entry.severity !== 'P1' && entry.severity !== 'P2' && entry.severity !== 'P3') ||
      typeof entry.line !== 'number'
    ) {
      throw new VigiaBaselineError(`Malformed baseline entry in ${resolved}.`);
    }
    entries.push({
      fingerprint: entry.fingerprint,
      rule: entry.rule,
      file: entry.file,
      severity: entry.severity,
      line: entry.line,
    });
  }

  return {
    version: 1,
    generatedAt: record.generatedAt,
    entries,
  };
}

/**
 * Writes a baseline snapshot to disk, creating parent directories if needed.
 */
export function saveBaseline(filePath: string, baseline: VigiaBaseline): void {
  const resolved = path.resolve(filePath);
  const dir = path.dirname(resolved);
  if (dir && dir !== '.') {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(resolved, `${JSON.stringify(baseline, null, 2)}\n`, 'utf8');
}

/**
 * Compares current findings against a baseline, returning only newly
 * introduced findings alongside debt-resolution statistics.
 */
export function diffBaseline(
  findings: readonly Finding[],
  baseline: VigiaBaseline,
  options: BaselineOptions = {},
): BaselineDiffResult {
  const baselineCounts = new Map<string, number>();
  for (const entry of baseline.entries) {
    baselineCounts.set(entry.fingerprint, (baselineCounts.get(entry.fingerprint) ?? 0) + 1);
  }

  const fingerprinted = fingerprintFindings(findings, options);
  const newFindings: Finding[] = [];
  const suppressedFindings: Finding[] = [];

  for (const item of fingerprinted) {
    const remaining = baselineCounts.get(item.entry.fingerprint) ?? 0;
    if (remaining > 0) {
      baselineCounts.set(item.entry.fingerprint, remaining - 1);
      suppressedFindings.push(item.finding);
    } else {
      newFindings.push(item.finding);
    }
  }

  let resolvedCount = 0;
  for (const remaining of baselineCounts.values()) {
    resolvedCount += remaining;
  }

  return {
    newFindings,
    suppressedFindings,
    resolvedCount,
    baselineTotal: baseline.entries.length,
  };
}
