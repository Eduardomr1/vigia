#!/usr/bin/env node
/**
 * Usage:
 *   vigia [path]               analyzes the tests and flows under that path
 *   vigia --files a.ts b.ts    analyzes specific files (the PR's own)
 *   vigia --src ./src          source root, enables detection of orphan
 *                              negative assertions
 *   vigia --format markdown    emits the comment ready to post on PR
 *   vigia --format json        emits structured JSON findings report
 *   vigia --format github      emits GitHub Actions workflow annotations
 *   vigia --format junit       emits JUnit XML report for CI test reporters
 *   vigia --format sarif       emits OASIS SARIF v2.1.0 for GitHub Code Scanning
 *   vigia -o results.sarif     redirects output to a file
 *   vigia --fail-on p2         fails on P1 or P2 findings (default: p1)
 *   vigia --max-findings N     fails if total findings exceed N (even when below fail-on)
 *   vigia --min-score N        fails if SuiteHealthScore drops below N (0-100)
 *   vigia --quiet              P1-only gate: suppresses P2/P3 findings and exits 1 only on P1
 *   vigia --list-rules         lists all registered AST rules (text, markdown, or json)
 *   vigia --config <file>      loads explicit .vigiarc.json / vigia.config.json
 *   vigia --disable-rule <ids> disables comma-separated rule IDs
 *   vigia --enable-rule <ids>  re-enables comma-separated rule IDs disabled in config
 *   vigia --only-rules <ids>   runs only the specified comma-separated rule IDs
 *   vigia --assertion-helper <names> registers custom assertion helper functions
 *   vigia --ignore <glob>      excludes matching test/flow files (repeatable)
 *   vigia --baseline <file>    ratchet mode: ignores findings captured in baseline JSON
 *   vigia --update-baseline    generates or refreshes the baseline JSON snapshot
 *
 * Exit code 1 when there's a P1 finding: that's what fails the CI job.
 */

import fs from 'node:fs';
import path from 'node:path';
import { analyzeFiles, collectTestFiles } from './analyze';
import { createBaseline, loadBaseline, saveBaseline, type VigiaBaseline } from './baseline';
import { loadConfig, resolveRulePolicy } from './config';
import {
  countBySeverity,
  formatGithubAnnotations,
  renderJson,
  renderJunitXml,
  renderReport,
  renderRuleCatalog,
  renderTerminalReport,
} from './report';
import { RULE_CATALOG } from './rules';
import { renderSarif } from './sarif';
import { computeSuiteHealthScore } from './score';
import type { AnalysisResult, Finding } from './types';

export type FailOnSeverity = 'P1' | 'P2' | 'P3';

export interface Args {
  readonly files: string[];
  readonly format: string;
  readonly root: string;
  readonly sourceRoot?: string;
  readonly output?: string;
  readonly failOn?: FailOnSeverity;
  readonly maxFindings?: number;
  readonly minScore?: number;
  readonly listRules: boolean;
  readonly quiet: boolean;
  readonly configPath?: string;
  readonly disableRules: string[];
  readonly enableRules: string[];
  readonly onlyRules: string[];
  readonly assertionHelpers: string[];
  readonly ignore: string[];
  readonly baselinePath?: string;
  readonly updateBaseline: boolean;
}

export interface CliRunResult {
  readonly exitCode: number;
  readonly outputText: string;
  readonly outputFile?: string;
}

export function resolveFailOn(raw?: string): FailOnSeverity {
  const upper = raw?.trim().toUpperCase();
  if (upper === 'P2') return 'P2';
  if (upper === 'P3') return 'P3';
  return 'P1';
}

export function resolveMaxFindings(raw?: string): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  return Number(trimmed);
}

export function resolveMinScore(raw?: string): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) return undefined;
  return parsed;
}

export function shouldFail(
  findings: readonly Finding[],
  failOn: FailOnSeverity = 'P1',
  maxFindings?: number,
): boolean {
  if (maxFindings !== undefined && findings.length > maxFindings) {
    return true;
  }
  const counts = countBySeverity(findings);
  if (failOn === 'P3') {
    return counts.P1 > 0 || counts.P2 > 0 || counts.P3 > 0;
  }
  if (failOn === 'P2') {
    return counts.P1 > 0 || counts.P2 > 0;
  }
  return counts.P1 > 0;
}

function splitRuleList(raw: string): string[] {
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/**
 * Walked by position, not by value: `--src ./demo ./demo` repeats the same
 * text in two different roles, and filtering by value would have dropped
 * the positional one.
 */
export function parseArgs(argv: readonly string[]): Args {
  const files: string[] = [];
  let format = 'text';
  let root: string | undefined;
  let sourceRoot: string | undefined;
  let output: string | undefined;
  let failOn: FailOnSeverity | undefined;
  let maxFindings: number | undefined;
  let minScore: number | undefined;
  let listRules = false;
  let quiet = false;
  let configPath: string | undefined;
  const disableRules: string[] = [];
  const enableRules: string[] = [];
  const onlyRules: string[] = [];
  const assertionHelpers: string[] = [];
  const ignore: string[] = [];
  let baselinePath: string | undefined;
  let updateBaseline = false;
  let collectingFiles = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) continue;

    if (arg === '--files') {
      collectingFiles = true;
      continue;
    }

    if (arg === '--list-rules') {
      listRules = true;
      collectingFiles = false;
      continue;
    }

    if (arg === '--quiet' || arg === '-q') {
      quiet = true;
      collectingFiles = false;
      continue;
    }

    if (arg === '--update-baseline') {
      updateBaseline = true;
      collectingFiles = false;
      continue;
    }

    if (arg === '--config') {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        configPath = next;
        i += 1;
      }
      collectingFiles = false;
      continue;
    }

    if (arg.startsWith('--config=')) {
      configPath = arg.slice('--config='.length);
      collectingFiles = false;
      continue;
    }

    if (arg === '--disable-rule' || arg === '--disable') {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        disableRules.push(...splitRuleList(next));
        i += 1;
      }
      collectingFiles = false;
      continue;
    }

    if (arg.startsWith('--disable-rule=')) {
      disableRules.push(...splitRuleList(arg.slice('--disable-rule='.length)));
      collectingFiles = false;
      continue;
    }

    if (arg.startsWith('--disable=')) {
      disableRules.push(...splitRuleList(arg.slice('--disable='.length)));
      collectingFiles = false;
      continue;
    }

    if (arg === '--enable-rule' || arg === '--enable') {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        enableRules.push(...splitRuleList(next));
        i += 1;
      }
      collectingFiles = false;
      continue;
    }

    if (arg.startsWith('--enable-rule=')) {
      enableRules.push(...splitRuleList(arg.slice('--enable-rule='.length)));
      collectingFiles = false;
      continue;
    }

    if (arg.startsWith('--enable=')) {
      enableRules.push(...splitRuleList(arg.slice('--enable='.length)));
      collectingFiles = false;
      continue;
    }

    if (arg === '--only-rules') {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        onlyRules.push(...splitRuleList(next));
        i += 1;
      }
      collectingFiles = false;
      continue;
    }

    if (arg.startsWith('--only-rules=')) {
      onlyRules.push(...splitRuleList(arg.slice('--only-rules='.length)));
      collectingFiles = false;
      continue;
    }

    if (arg === '--assertion-helper' || arg === '--assertion-helpers') {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        assertionHelpers.push(...splitRuleList(next));
        i += 1;
      }
      collectingFiles = false;
      continue;
    }

    if (arg.startsWith('--assertion-helper=')) {
      assertionHelpers.push(...splitRuleList(arg.slice('--assertion-helper='.length)));
      collectingFiles = false;
      continue;
    }

    if (arg.startsWith('--assertion-helpers=')) {
      assertionHelpers.push(...splitRuleList(arg.slice('--assertion-helpers='.length)));
      collectingFiles = false;
      continue;
    }

    if (arg === '--ignore') {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        ignore.push(next);
        i += 1;
      }
      collectingFiles = false;
      continue;
    }

    if (arg.startsWith('--ignore=')) {
      ignore.push(arg.slice('--ignore='.length));
      collectingFiles = false;
      continue;
    }

    if (arg === '--baseline') {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        baselinePath = next;
        i += 1;
      }
      collectingFiles = false;
      continue;
    }

    if (arg.startsWith('--baseline=')) {
      baselinePath = arg.slice('--baseline='.length);
      collectingFiles = false;
      continue;
    }

    if (arg === '--format') {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        format = next;
        i += 1;
      }
      collectingFiles = false;
      continue;
    }

    if (arg.startsWith('--format=')) {
      format = arg.slice('--format='.length);
      collectingFiles = false;
      continue;
    }

    if (arg === '--fail-on') {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        failOn = resolveFailOn(next);
        i += 1;
      }
      collectingFiles = false;
      continue;
    }

    if (arg.startsWith('--fail-on=')) {
      failOn = resolveFailOn(arg.slice('--fail-on='.length));
      collectingFiles = false;
      continue;
    }

    if (arg === '--max-findings') {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        maxFindings = resolveMaxFindings(next);
        i += 1;
      }
      collectingFiles = false;
      continue;
    }

    if (arg.startsWith('--max-findings=')) {
      maxFindings = resolveMaxFindings(arg.slice('--max-findings='.length));
      collectingFiles = false;
      continue;
    }

    if (arg === '--min-score') {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        minScore = resolveMinScore(next);
        i += 1;
      }
      collectingFiles = false;
      continue;
    }

    if (arg.startsWith('--min-score=')) {
      minScore = resolveMinScore(arg.slice('--min-score='.length));
      collectingFiles = false;
      continue;
    }

    if (arg === '--output' || arg === '-o') {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        output = next;
        i += 1;
      }
      collectingFiles = false;
      continue;
    }

    if (arg.startsWith('--output=')) {
      output = arg.slice('--output='.length);
      collectingFiles = false;
      continue;
    }

    if (arg.startsWith('-o=')) {
      output = arg.slice('-o='.length);
      collectingFiles = false;
      continue;
    }

    if (arg === '--src') {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        sourceRoot = next;
        i += 1;
      }
      collectingFiles = false;
      continue;
    }

    if (arg.startsWith('--src=')) {
      sourceRoot = arg.slice('--src='.length);
      collectingFiles = false;
      continue;
    }

    if (arg.startsWith('--') || (arg.startsWith('-') && arg.length > 1)) {
      collectingFiles = false;
      continue;
    }

    if (collectingFiles) {
      files.push(arg);
    } else {
      root ??= arg;
    }
  }

  return {
    files,
    format: format.trim(),
    root: root ?? '.',
    listRules,
    quiet,
    disableRules,
    enableRules,
    onlyRules,
    assertionHelpers,
    ignore,
    updateBaseline,
    ...(sourceRoot ? { sourceRoot } : {}),
    ...(output ? { output } : {}),
    ...(failOn ? { failOn } : {}),
    ...(maxFindings !== undefined ? { maxFindings } : {}),
    ...(minScore !== undefined ? { minScore } : {}),
    ...(configPath ? { configPath } : {}),
    ...(baselinePath ? { baselinePath } : {}),
  };
}

function readFindingSources(findings: readonly Finding[]): Map<string, string> {
  const sources = new Map<string, string>();
  for (const f of findings) {
    if (sources.has(f.file)) continue;
    try {
      sources.set(f.file, fs.readFileSync(f.file, 'utf8'));
    } catch {
      // File may not exist on disk (e.g. synthetic test inputs); skip codeframe.
    }
  }
  return sources;
}

function emitCliOutput(
  outputText: string,
  output: string | undefined,
  writeStdout: boolean,
): void {
  const finalContent =
    outputText.length === 0 || outputText.endsWith('\n') ? outputText : `${outputText}\n`;
  if (output) {
    const dir = path.dirname(output);
    if (dir && dir !== '.') {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(output, finalContent, 'utf8');
  } else if (writeStdout) {
    process.stdout.write(finalContent);
  }
}

function resolveFromConfigDir(target: string, configPath?: string): string {
  if (path.isAbsolute(target) || !configPath) {
    return target;
  }
  return path.resolve(path.dirname(configPath), target);
}

export function runCli(
  argv: readonly string[] = process.argv.slice(2),
  options?: { writeStdout?: boolean },
): CliRunResult {
  const {
    files,
    format,
    root,
    sourceRoot,
    output,
    failOn,
    maxFindings,
    minScore,
    listRules,
    quiet,
    configPath,
    disableRules,
    enableRules,
    onlyRules,
    assertionHelpers,
    ignore,
    baselinePath,
    updateBaseline,
  } = parseArgs(argv);
  const normalizedFormat = format.toLowerCase();
  const writeStdout = options?.writeStdout ?? true;

  if (listRules) {
    const outputText = renderRuleCatalog(RULE_CATALOG, normalizedFormat);
    emitCliOutput(outputText, output, writeStdout);
    return {
      exitCode: 0,
      outputText,
      ...(output ? { outputFile: output } : {}),
    };
  }

  const discoveryRoot = root !== '.' ? root : process.cwd();
  const loadedConfig = loadConfig({
    ...(configPath ? { configPath } : {}),
    cwd: discoveryRoot,
  });
  const cfg = loadedConfig.config;

  const effectiveSourceRoot =
    sourceRoot ?? (cfg.sourceRoot ? resolveFromConfigDir(cfg.sourceRoot, loadedConfig.configPath) : undefined);
  const effectiveIgnore = [...(cfg.ignore ?? []), ...ignore];
  const effectiveAssertionHelpers = Array.from(
    new Set([...(cfg.assertionHelpers ?? []), ...assertionHelpers]),
  );
  const effectiveQuiet = quiet || (cfg.quiet ?? false);
  const effectiveFailOn = effectiveQuiet ? 'P1' : (failOn ?? cfg.failOn ?? 'P1');
  const effectiveMaxFindings = maxFindings ?? cfg.maxFindings;
  const effectiveMinScore = minScore ?? cfg.minScore;
  const baseDir = loadedConfig.configPath ? path.dirname(loadedConfig.configPath) : root;

  const policy = resolveRulePolicy(cfg, { disableRules, enableRules, onlyRules });
  if (writeStdout && policy.unknownRules.length > 0) {
    process.stderr.write(`Warning: unknown rule ID(s): ${policy.unknownRules.join(', ')}\n`);
  }

  const targets = files.length > 0 ? files : collectTestFiles(root, effectiveIgnore);
  const resolvedBaselinePath =
    baselinePath ?? (cfg.baseline ? resolveFromConfigDir(cfg.baseline, loadedConfig.configPath) : undefined);

  if (updateBaseline) {
    const targetBaselinePath = resolvedBaselinePath ?? path.join(baseDir, '.vigia-baseline.json');
    const rawForBaseline = analyzeFiles(targets, {
      rules: policy.activeRules,
      disabledRules: policy.disabledRules,
      severityOverrides: policy.severityOverrides,
      ignore: effectiveIgnore,
      rootDir: baseDir,
      ...(effectiveAssertionHelpers.length > 0
        ? { assertionHelpers: effectiveAssertionHelpers }
        : {}),
      ...(effectiveSourceRoot ? { sourceRoot: effectiveSourceRoot } : {}),
    });
    const sources = readFindingSources(rawForBaseline.findings);
    const snapshot = createBaseline(rawForBaseline.findings, { baseDir, sources });
    saveBaseline(targetBaselinePath, snapshot);

    const outputText =
      normalizedFormat === 'json'
        ? `${JSON.stringify({ updated: targetBaselinePath, totalEntries: snapshot.entries.length }, null, 2)}\n`
        : `Updated baseline at ${targetBaselinePath} with ${snapshot.entries.length} entry/entries.\n`;
    emitCliOutput(outputText, output, writeStdout);
    return {
      exitCode: 0,
      outputText,
      ...(output ? { outputFile: output } : {}),
    };
  }

  const baseline: VigiaBaseline | undefined = resolvedBaselinePath
    ? loadBaseline(resolvedBaselinePath)
    : undefined;

  const rawResult = analyzeFiles(targets, {
    rules: policy.activeRules,
    disabledRules: policy.disabledRules,
    severityOverrides: policy.severityOverrides,
    ignore: effectiveIgnore,
    rootDir: baseDir,
    ...(effectiveAssertionHelpers.length > 0
      ? { assertionHelpers: effectiveAssertionHelpers }
      : {}),
    ...(effectiveSourceRoot ? { sourceRoot: effectiveSourceRoot } : {}),
    ...(baseline ? { baseline } : {}),
  });

  const result: AnalysisResult = effectiveQuiet
    ? {
        filesAnalyzed: rawResult.filesAnalyzed,
        findings: rawResult.findings.filter((f) => f.severity === 'P1'),
        ...(rawResult.baseline ? { baseline: rawResult.baseline } : {}),
      }
    : rawResult;

  let outputText = '';
  if (normalizedFormat === 'sarif') {
    outputText = renderSarif(result);
  } else if (normalizedFormat === 'markdown') {
    outputText = `${renderReport(result)}\n`;
  } else if (normalizedFormat === 'json') {
    outputText = `${renderJson(result)}\n`;
  } else if (normalizedFormat === 'github') {
    const annotations = formatGithubAnnotations(result);
    outputText = annotations.length > 0 ? `${annotations}\n` : '';
  } else if (normalizedFormat === 'junit') {
    outputText = `${renderJunitXml(result)}\n`;
  } else {
    const sources = readFindingSources(result.findings);
    outputText = renderTerminalReport(result, sources);
  }

  emitCliOutput(outputText, output, writeStdout);

  const healthFailed =
    effectiveMinScore !== undefined && computeSuiteHealthScore(result).score < effectiveMinScore;
  const exitCode =
    shouldFail(result.findings, effectiveFailOn, effectiveMaxFindings) || healthFailed ? 1 : 0;
  return {
    exitCode,
    outputText,
    ...(output ? { outputFile: output } : {}),
  };
}

export function main(): void {
  const { exitCode } = runCli(process.argv.slice(2));
  process.exitCode = exitCode;
}

if (typeof require !== 'undefined' && require.main === module) {
  main();
}

