/**
 * Format of the comment posted on the Pull Request.
 *
 * In Markdown and grouped by file: whoever reads a PR reviews it file by
 * file, not rule by rule. Includes an executive summary table for quick
 * triage of blocker issues.
 */

import { RULE_CATALOG, type RuleDescriptor } from './rules';
import { RULE_DESCRIPTIONS } from './sarif';
import { computeSuiteHealthScore } from './score';
import type { AnalysisResult, BaselineSummary, Finding, Severity } from './types';

const SEVERITY_ORDER: Record<Severity, number> = { P1: 0, P2: 1, P3: 2 };
const SEVERITY_TO_GITHUB_LEVEL: Record<Severity, 'error' | 'warning' | 'notice'> = {
  P1: 'error',
  P2: 'warning',
  P3: 'notice',
};

function escapeGithubProperty(value: string): string {
  return value
    .replace(/%/g, '%25')
    .replace(/\r/g, '%0D')
    .replace(/\n/g, '%0A')
    .replace(/:/g, '%3A')
    .replace(/,/g, '%2C');
}

function escapeGithubData(value: string): string {
  return value
    .replace(/%/g, '%25')
    .replace(/\r/g, '%0D')
    .replace(/\n/g, '%0A');
}

/**
 * Formats findings as GitHub Actions workflow command annotations
 * (`::error`, `::warning`, `::notice`) for inline PR diff diagnostics.
 */
export function formatGithubAnnotations(result: AnalysisResult): string {
  if (result.findings.length === 0) {
    return '';
  }

  return result.findings
    .map((f) => {
      const level = SEVERITY_TO_GITHUB_LEVEL[f.severity];
      const escapedFile = escapeGithubProperty(f.file.replace(/\\/g, '/'));
      const line = Number.isFinite(f.line) ? Math.max(1, Math.floor(f.line)) : 1;
      const column = Number.isFinite(f.column) ? Math.max(1, Math.floor(f.column)) : 1;
      const escapedTitle = escapeGithubProperty(`vigia (${f.rule})`);
      const escapedMessage = escapeGithubData(f.message);
      const escapedHint = escapeGithubData(f.hint);
      return `::${level} file=${escapedFile},line=${line},col=${column},title=${escapedTitle}::${escapedMessage} Hint: ${escapedHint}`;
    })
    .join('\n');
}

export interface CodeframeOptions {
  readonly contextLines?: number;
}

/**
 * Renders a 1-based source codeframe around `line` with `+/- contextLines`
 * (default 1) and a `^` caret aligned to `column`.
 */
export function renderCodeframeSnippet(
  source: string,
  line: number,
  column: number,
  options: CodeframeOptions = {},
): string {
  if (!source || !Number.isFinite(line) || line < 1) {
    return '';
  }

  const lines = source.split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === '' && line < lines.length) {
    lines.pop();
  }

  const targetLine = Math.floor(line);
  if (targetLine > lines.length) {
    return '';
  }

  const context =
    options.contextLines !== undefined && Number.isFinite(options.contextLines)
      ? Math.max(0, Math.floor(options.contextLines))
      : 1;

  const startLine = Math.max(1, targetLine - context);
  const endLine = Math.min(lines.length, targetLine + context);
  const gutterWidth = String(endLine).length;
  const output: string[] = [];

  for (let current = startLine; current <= endLine; current += 1) {
    const lineText = lines[current - 1] ?? '';
    const marker = current === targetLine ? '>' : ' ';
    const lineNumber = String(current).padStart(gutterWidth, ' ');
    output.push(`${marker} ${lineNumber} | ${lineText}`);

    if (current === targetLine) {
      const safeColumn = Number.isFinite(column) && column >= 1 ? Math.floor(column) : 1;
      const offset = Math.min(safeColumn - 1, lineText.length);
      const prefix = lineText.slice(0, offset).replace(/[^\t]/g, ' ');
      output.push(`  ${' '.repeat(gutterWidth)} | ${prefix}^`);
    }
  }

  return output.join('\n');
}

/**
 * Renders findings for terminal display, embedding codeframe snippets when
 * source text is available in `sources`.
 */
export function renderTerminalReport(
  result: AnalysisResult,
  sources?: ReadonlyMap<string, string>,
): string {
  const baselineSuffix = result.baseline
    ? ` (${result.baseline.suppressedCount} baselined, ${result.baseline.resolvedCount} resolved)`
    : '';

  if (result.findings.length === 0) {
    const label = result.baseline ? 'No new findings' : 'No findings';
    return `${label} in ${result.filesAnalyzed} file(s)${baselineSuffix}.\n`;
  }

  const counts = countBySeverity(result.findings);
  const blocks: string[] = [];

  for (const f of result.findings) {
    const header = `${f.file}:${f.line}:${f.column}  ${f.severity}  ${f.rule}  ${f.message}`;
    const source = sources?.get(f.file);
    const snippet = source !== undefined ? renderCodeframeSnippet(source, f.line, f.column) : '';
    blocks.push(snippet ? `${header}\n${snippet}` : header);
  }

  const hasSnippets = blocks.some((block) => block.includes('\n'));
  const separator = hasSnippets ? '\n\n' : '\n';
  const summary = `${result.findings.length} finding(s): ${counts.P1} P1, ${counts.P2} P2, ${counts.P3} P3${baselineSuffix}\n`;
  return `${blocks.join(separator)}\n\n${summary}`;
}

export interface RuleCatalogEntrySummary {
  readonly id: string;
  readonly severity: Severity;
  readonly description: string;
}

/**
 * Formats all registered AST rules in `RULE_CATALOG` as a terminal table,
 * Markdown table, or structured JSON payload.
 */
export function renderRuleCatalog(
  entries: readonly RuleDescriptor[] = RULE_CATALOG,
  format = 'text',
): string {
  const summaries: RuleCatalogEntrySummary[] = entries.map((entry) => ({
    id: entry.id,
    severity: entry.severity,
    description: RULE_DESCRIPTIONS[entry.id] ?? `Test quality rule: ${entry.id}`,
  }));

  const normalized = format.trim().toLowerCase();
  if (normalized === 'json') {
    return `${JSON.stringify({ totalRules: summaries.length, rules: summaries }, null, 2)}\n`;
  }

  if (normalized === 'markdown') {
    const rows = [
      `## Vigía AST Rule Catalog (${summaries.length} rules)`,
      '',
      '| Rule ID | Severity | Description |',
      '| :--- | :---: | :--- |',
      ...summaries.map(
        (r) => `| \`${r.id}\` | **${r.severity}** | ${r.description.replace(/\|/g, '\\|')} |`,
      ),
    ];
    return `${rows.join('\n')}\n`;
  }

  const idWidth = Math.max('Rule ID'.length, ...summaries.map((r) => r.id.length));
  const sevWidth = Math.max('Severity'.length, ...summaries.map((r) => r.severity.length));
  const header = `${'Rule ID'.padEnd(idWidth)}  ${'Severity'.padEnd(sevWidth)}  Description`;
  const divider = `${'-'.repeat(idWidth)}  ${'-'.repeat(sevWidth)}  ${'-'.repeat(40)}`;
  const rows = summaries.map(
    (r) => `${r.id.padEnd(idWidth)}  ${r.severity.padEnd(sevWidth)}  ${r.description}`,
  );
  return [`Vigía AST Rule Catalog (${summaries.length} rules)`, '', header, divider, ...rows, ''].join('\n');
}

/**
 * Renders an executive markdown table of findings sorted by severity and location.
 */
export function renderExecutiveTable(findings: readonly Finding[]): string {
  const sorted = [...findings].sort(
    (a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      a.file.localeCompare(b.file) ||
      a.line - b.line,
  );

  const rows = [
    '| File | Line | Severity | Rule | Message |',
    '| :--- | :---: | :---: | :--- | :--- |',
  ];

  for (const f of sorted) {
    const escapedMsg = f.message.replace(/\|/g, '\\|');
    rows.push(`| \`${f.file}\` | ${f.line} | **${f.severity}** | \`${f.rule}\` | ${escapedMsg} |`);
  }

  return rows.join('\n');
}

export function renderReport(result: AnalysisResult): string {
  const { findings, filesAnalyzed, baseline } = result;
  const plural = filesAnalyzed === 1 ? 'file' : 'files';

  if (findings.length === 0) {
    if (baseline) {
      return `## Vigía\n\nNo new findings in ${filesAnalyzed} test ${plural} (${baseline.suppressedCount} baselined, ${baseline.resolvedCount} resolved).`;
    }
    return `## Vigía\n\nNo findings in ${filesAnalyzed} test ${plural}.`;
  }

  const counts = countBySeverity(findings);
  const summary = (['P1', 'P2', 'P3'] as const)
    .filter((s) => counts[s] > 0)
    .map((s) => `**${counts[s]} ${s}**`)
    .join(' · ');

  const lines = [
    '## Vigía',
    '',
    `${findings.length} ${findings.length === 1 ? 'finding' : 'findings'} in ${filesAnalyzed} ${plural}: ${summary}`,
    ...(baseline
      ? [
          '',
          `Baseline ratchet: **${baseline.suppressedCount}** baselined · **${baseline.resolvedCount}** resolved.`,
        ]
      : []),
    '',
    '### Executive Summary',
    '',
    renderExecutiveTable(findings),
    '',
  ];

  for (const [file, group] of groupByFile(findings)) {
    lines.push(`### \`${file}\``, '');
    for (const f of group) {
      lines.push(`- **${f.severity}** · line ${f.line} · \`${f.rule}\``);
      lines.push(`  ${f.message}`);
      lines.push(`  _${f.hint}_`);
    }
    lines.push('');
  }

  lines.push('<!-- vigia -->');
  return lines.join('\n');
}

export interface JsonReport {
  readonly summary: {
    readonly filesAnalyzed: number;
    readonly totalFindings: number;
    readonly p1: number;
    readonly p2: number;
    readonly p3: number;
    readonly baseline?: BaselineSummary;
  };
  readonly findings: readonly {
    readonly rule: string;
    readonly severity: Severity;
    readonly file: string;
    readonly line: number;
    readonly column: number;
    readonly message: string;
    readonly hint: string;
  }[];
}

export function renderJson(result: AnalysisResult): string {
  const counts = countBySeverity(result.findings);
  const payload: JsonReport = {
    summary: {
      filesAnalyzed: result.filesAnalyzed,
      totalFindings: result.findings.length,
      p1: counts.P1,
      p2: counts.P2,
      p3: counts.P3,
      ...(result.baseline ? { baseline: result.baseline } : {}),
    },
    findings: result.findings.map((f) => ({
      rule: f.rule,
      severity: f.severity,
      file: f.file,
      line: f.line,
      column: f.column,
      message: f.message,
      hint: f.hint,
    })),
  };
  return JSON.stringify(payload, null, 2);
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export interface JunitOptions {
  readonly suiteName?: string;
}

/**
 * Formats findings as a JUnit XML report (`<testsuites>`) compatible with
 * Jenkins, GitLab CI, CircleCI, Azure DevOps, and GitHub test reporters.
 */
export function renderJunitXml(result: AnalysisResult, options: JunitOptions = {}): string {
  const suiteName = options.suiteName?.trim() || 'vigia';
  const health = computeSuiteHealthScore(result);
  const groups = groupByFile(result.findings);
  const totalFailures = result.findings.length;
  const totalTests = Math.max(1, totalFailures);

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="${escapeXml(suiteName)}" tests="${totalTests}" failures="${totalFailures}" errors="0">`,
  ];

  if (groups.size === 0) {
    lines.push(
      `  <testsuite name="${escapeXml(suiteName)}" tests="1" failures="0" errors="0">`,
      '    <properties>',
      `      <property name="vigia.filesAnalyzed" value="${result.filesAnalyzed}"/>`,
      `      <property name="vigia.healthScore" value="${health.score}"/>`,
      `      <property name="vigia.healthGrade" value="${health.grade}"/>`,
      '    </properties>',
      `    <testcase classname="${escapeXml(suiteName)}" name="All ${result.filesAnalyzed} analyzed test file(s) passed Vigia checks"/>`,
      '  </testsuite>',
    );
  } else {
    for (const [file, group] of groups) {
      const normalizedFile = file.replace(/\\/g, '/');
      lines.push(
        `  <testsuite name="${escapeXml(normalizedFile)}" tests="${group.length}" failures="${group.length}" errors="0">`,
      );
      for (const f of group) {
        const caseName = `[${f.severity}] ${f.rule} (${normalizedFile}:${f.line}:${f.column})`;
        const body = `${f.message}\nLocation: ${normalizedFile}:${f.line}:${f.column}\nHint: ${f.hint}`;
        lines.push(
          `    <testcase classname="${escapeXml(normalizedFile)}" name="${escapeXml(caseName)}">`,
          `      <failure type="${escapeXml(`${f.severity}:${f.rule}`)}" message="${escapeXml(f.message)}">${escapeXml(body)}</failure>`,
          '    </testcase>',
        );
      }
      lines.push('  </testsuite>');
    }
  }

  lines.push('</testsuites>');
  return lines.join('\n');
}

export function countBySeverity(findings: readonly Finding[]): Record<Severity, number> {
  const counts: Record<Severity, number> = { P1: 0, P2: 0, P3: 0 };
  for (const f of findings) counts[f.severity] += 1;
  return counts;
}

function groupByFile(findings: readonly Finding[]): Map<string, Finding[]> {
  const groups = new Map<string, Finding[]>();
  for (const f of findings) {
    const bucket = groups.get(f.file);
    if (bucket) bucket.push(f);
    else groups.set(f.file, [f]);
  }
  for (const group of groups.values()) {
    group.sort(
      (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.line - b.line,
    );
  }
  return groups;
}
