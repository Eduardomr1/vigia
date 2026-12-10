/**
 * Walks test files and applies the rules.
 */

import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

import { diffBaseline, type VigiaBaseline } from './baseline';
import { applySeverityOverrides, matchesAnyGlob } from './config';
import { collectKnownIds, orphanNegativeAssertions, type KnownIds } from './orphan';
import { rules, type Rule, type RuleContext } from './rules';
import { applySuppressions, extractSuppressions } from './suppressions';
import type { AnalysisResult, BaselineSummary, Finding, Severity } from './types';

const TEST_FILE = /\.(test|spec)\.(ts|tsx|js|jsx)$/;
const FLOW_FILE = /\.(ya?ml)$/;
const IGNORED_DIRS = new Set(['node_modules', 'dist', 'coverage', '.git', 'build']);

export function isTestFile(file: string): boolean {
  return TEST_FILE.test(file);
}

/** E2E flows in YAML (Maestro). Only analyzed for negative assertions. */
export function isFlowFile(file: string): boolean {
  return FLOW_FILE.test(file);
}

export interface AnalyzeOptions {
  readonly rules?: readonly Rule[];
  /**
   * Source code root. With it, the identifiers the app can produce are
   * collected, to detect orphan negative assertions. Without it, that rule
   * doesn't apply: without knowing what identifiers exist, any finding
   * would be a guess.
   */
  readonly sourceRoot?: string;
  /** Glob patterns of test/flow files to exclude from analysis. */
  readonly ignore?: readonly string[];
  /** Base directory for resolving relative ignore globs and baseline paths. */
  readonly rootDir?: string;
  /** Rule IDs suppressed globally via configuration or CLI flags. */
  readonly disabledRules?: ReadonlySet<string>;
  /** Per-rule severity overrides from configuration. */
  readonly severityOverrides?: ReadonlyMap<string, Severity>;
  /** Custom assertion helper function names or dotted paths (e.g. `assertValidOrder`). */
  readonly assertionHelpers?: readonly string[];
  /** Optional baseline snapshot used to filter out previously accepted findings. */
  readonly baseline?: VigiaBaseline;
}

export interface AnalyzeSourceOptions {
  readonly assertionHelpers?: readonly string[];
}

function normalizeAssertionHelpers(
  helpers?: readonly string[],
): ReadonlySet<string> | undefined {
  if (!helpers || helpers.length === 0) return undefined;
  const cleaned = helpers.map((h) => h.trim()).filter((h) => h.length > 0);
  return cleaned.length > 0 ? new Set(cleaned) : undefined;
}

/** Analyzes a file's contents. Kept separate from disk access so it's testable. */
export function analyzeSource(
  file: string,
  code: string,
  active: readonly Rule[] = rules,
  options?: AnalyzeSourceOptions,
): Finding[] {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
  const helperSet = normalizeAssertionHelpers(options?.assertionHelpers);
  const context: RuleContext = {
    file,
    source,
    ...(helperSet ? { assertionHelpers: helperSet } : {}),
  };

  const rawFindings = active
    .flatMap((rule) => rule(context))
    .sort((a, b) => a.line - b.line || a.column - b.column);

  const suppressions = extractSuppressions(code);
  if (suppressions.length === 0) {
    return rawFindings;
  }
  return applySuppressions(rawFindings, suppressions, file);
}

export function analyzeFiles(
  files: readonly string[],
  options: AnalyzeOptions = {},
): AnalysisResult {
  const active = options.rules ?? rules;
  const disabled = options.disabledRules;
  const orphanEnabled = !disabled?.has('orphan-negative-assertion');
  const known: KnownIds | null =
    options.sourceRoot && orphanEnabled ? collectKnownIds(options.sourceRoot) : null;

  let findings: Finding[] = [];
  const sources = new Map<string, string>();
  let filesAnalyzed = 0;

  for (const file of files) {
    const test = isTestFile(file);
    const flow = isFlowFile(file);
    if (!test && !flow) continue;
    if (options.ignore && matchesAnyGlob(file, options.ignore, options.rootDir)) {
      continue;
    }

    let code: string;
    try {
      code = fs.readFileSync(file, 'utf8');
    } catch {
      // A file deleted in the PR still shows up in the diff. Not an
      // error: there's simply nothing left to analyze.
      continue;
    }

    filesAnalyzed += 1;
    if (options.baseline) {
      sources.set(file, code);
    }

    // YAML flows have no TypeScript AST: only the negative-assertion rule
    // applies to them.
    if (test) {
      const sourceFindings = analyzeSource(file, code, active, {
        ...(options.assertionHelpers ? { assertionHelpers: options.assertionHelpers } : {}),
      });
      findings.push(
        ...(disabled ? sourceFindings.filter((f) => !disabled.has(f.rule)) : sourceFindings),
      );
    }
    if (known) findings.push(...orphanNegativeAssertions(file, code, known));
  }

  if (options.severityOverrides && options.severityOverrides.size > 0) {
    findings = applySeverityOverrides(findings, options.severityOverrides);
  }

  findings.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);

  if (options.baseline) {
    const diff = diffBaseline(findings, options.baseline, {
      ...(options.rootDir ? { baseDir: options.rootDir } : {}),
      sources,
    });
    const baselineSummary: BaselineSummary = {
      baselineTotal: diff.baselineTotal,
      suppressedCount: diff.suppressedFindings.length,
      resolvedCount: diff.resolvedCount,
    };
    return {
      findings: [...diff.newFindings],
      filesAnalyzed,
      baseline: baselineSummary,
    };
  }

  return { findings, filesAnalyzed };
}

/** Lists the test files and E2E flows under a directory. */
export function collectTestFiles(root: string, ignore: readonly string[] = []): string[] {
  const found: string[] = [];

  function visit(dir: string): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name)) visit(full);
      } else if (isTestFile(entry.name) || isFlowFile(entry.name)) {
        if (ignore.length === 0 || !matchesAnyGlob(full, ignore, root)) {
          found.push(full);
        }
      }
    }
  }

  visit(root);
  return found.sort();
}
