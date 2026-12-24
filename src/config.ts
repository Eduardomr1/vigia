/**
 * Project configuration loader, glob matcher, and rule policy resolver for Vigía.
 *
 * Supports `.vigiarc.json`, `vigia.config.json`, and the `"vigia"` section of
 * `package.json`, keeping zero runtime dependencies beyond Node built-ins.
 */

import fs from 'node:fs';
import path from 'node:path';

import { RULE_CATALOG, type Rule } from './rules';
import type { Finding, Severity } from './types';

export type RuleSetting = boolean | 'off' | Severity;

export interface VigiaConfig {
  readonly rules?: Readonly<Record<string, RuleSetting>>;
  readonly ignore?: readonly string[];
  readonly assertionHelpers?: readonly string[];
  readonly sourceRoot?: string;
  readonly failOn?: Severity;
  readonly maxFindings?: number;
  readonly minScore?: number;
  readonly quiet?: boolean;
  readonly baseline?: string;
}

export interface LoadedConfig {
  readonly config: VigiaConfig;
  readonly configPath?: string;
}

export interface RulePolicyOverrides {
  readonly disableRules?: readonly string[];
  readonly enableRules?: readonly string[];
  readonly onlyRules?: readonly string[];
}

export interface ResolvedRulePolicy {
  readonly activeRules: readonly Rule[];
  readonly severityOverrides: ReadonlyMap<string, Severity>;
  readonly disabledRules: ReadonlySet<string>;
  readonly unknownRules: readonly string[];
}

export const CONFIG_FILENAMES = ['.vigiarc.json', 'vigia.config.json'] as const;

const NON_CATALOG_RULES = new Set([
  'orphan-negative-assertion',
  'unjustified-suppression',
  'unused-suppression',
]);

export class VigiaConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VigiaConfigError';
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeSeverity(raw: unknown): Severity | null {
  if (typeof raw !== 'string') return null;
  const upper = raw.trim().toUpperCase();
  if (upper === 'P1' || upper === 'P2' || upper === 'P3') {
    return upper;
  }
  return null;
}

function normalizeRuleSetting(raw: unknown, ruleId: string, origin: string): RuleSetting {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.toLowerCase() === 'off') return 'off';
    const sev = normalizeSeverity(trimmed);
    if (sev) return sev;
  }
  throw new VigiaConfigError(
    `Invalid setting for rule "${ruleId}" in ${origin}: expected boolean, "off", "P1", "P2", or "P3".`,
  );
}

/**
 * Validates and normalizes an untrusted configuration object.
 */
export function validateConfig(raw: unknown, origin = 'config'): VigiaConfig {
  if (!isPlainObject(raw)) {
    throw new VigiaConfigError(`Configuration in ${origin} must be a JSON object.`);
  }

  let rules: Record<string, RuleSetting> | undefined;
  if (raw.rules !== undefined) {
    if (!isPlainObject(raw.rules)) {
      throw new VigiaConfigError(`"rules" in ${origin} must be an object mapping rule IDs to settings.`);
    }
    rules = {};
    for (const [ruleId, setting] of Object.entries(raw.rules)) {
      const normalizedId = ruleId.trim();
      if (normalizedId.length === 0) {
        throw new VigiaConfigError(`Empty rule ID in ${origin}.`);
      }
      rules[normalizedId] = normalizeRuleSetting(setting, normalizedId, origin);
    }
  }

  let ignore: string[] | undefined;
  if (raw.ignore !== undefined) {
    if (!Array.isArray(raw.ignore) || raw.ignore.some((item) => typeof item !== 'string' || item.trim() === '')) {
      throw new VigiaConfigError(`"ignore" in ${origin} must be an array of non-empty glob strings.`);
    }
    ignore = raw.ignore.map((pattern) => pattern.trim());
  }

  let assertionHelpers: string[] | undefined;
  if (raw.assertionHelpers !== undefined) {
    if (
      !Array.isArray(raw.assertionHelpers) ||
      raw.assertionHelpers.some((item) => typeof item !== 'string' || item.trim() === '')
    ) {
      throw new VigiaConfigError(
        `"assertionHelpers" in ${origin} must be an array of non-empty helper function names.`,
      );
    }
    assertionHelpers = Array.from(new Set(raw.assertionHelpers.map((helper) => helper.trim())));
  }

  let sourceRoot: string | undefined;
  if (raw.sourceRoot !== undefined) {
    if (typeof raw.sourceRoot !== 'string' || raw.sourceRoot.trim().length === 0) {
      throw new VigiaConfigError(`"sourceRoot" in ${origin} must be a non-empty string.`);
    }
    sourceRoot = raw.sourceRoot.trim();
  }

  let failOn: Severity | undefined;
  if (raw.failOn !== undefined) {
    const sev = normalizeSeverity(raw.failOn);
    if (!sev) {
      throw new VigiaConfigError(`"failOn" in ${origin} must be "P1", "P2", or "P3".`);
    }
    failOn = sev;
  }

  let maxFindings: number | undefined;
  if (raw.maxFindings !== undefined) {
    if (
      typeof raw.maxFindings !== 'number' ||
      !Number.isInteger(raw.maxFindings) ||
      raw.maxFindings < 0
    ) {
      throw new VigiaConfigError(`"maxFindings" in ${origin} must be a non-negative integer.`);
    }
    maxFindings = raw.maxFindings;
  }

  let minScore: number | undefined;
  if (raw.minScore !== undefined) {
    if (
      typeof raw.minScore !== 'number' ||
      !Number.isFinite(raw.minScore) ||
      raw.minScore < 0 ||
      raw.minScore > 100
    ) {
      throw new VigiaConfigError(`"minScore" in ${origin} must be a number between 0 and 100.`);
    }
    minScore = raw.minScore;
  }

  let quiet: boolean | undefined;
  if (raw.quiet !== undefined) {
    if (typeof raw.quiet !== 'boolean') {
      throw new VigiaConfigError(`"quiet" in ${origin} must be a boolean.`);
    }
    quiet = raw.quiet;
  }

  let baseline: string | undefined;
  if (raw.baseline !== undefined) {
    if (typeof raw.baseline !== 'string' || raw.baseline.trim().length === 0) {
      throw new VigiaConfigError(`"baseline" in ${origin} must be a non-empty string.`);
    }
    baseline = raw.baseline.trim();
  }

  return {
    ...(rules !== undefined ? { rules } : {}),
    ...(ignore !== undefined ? { ignore } : {}),
    ...(assertionHelpers !== undefined ? { assertionHelpers } : {}),
    ...(sourceRoot !== undefined ? { sourceRoot } : {}),
    ...(failOn !== undefined ? { failOn } : {}),
    ...(maxFindings !== undefined ? { maxFindings } : {}),
    ...(minScore !== undefined ? { minScore } : {}),
    ...(quiet !== undefined ? { quiet } : {}),
    ...(baseline !== undefined ? { baseline } : {}),
  };
}

/**
 * Walks parent directories from `startDir` looking for `.vigiarc.json`,
 * `vigia.config.json`, or a `package.json` with a `"vigia"` object key.
 */
export function discoverConfigPath(startDir: string): string | undefined {
  let current = path.resolve(startDir);
  try {
    if (fs.existsSync(current) && fs.statSync(current).isFile()) {
      current = path.dirname(current);
    }
  } catch {
    // Proceed with resolved directory path.
  }

  while (true) {
    for (const filename of CONFIG_FILENAMES) {
      const candidate = path.join(current, filename);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    }

    const pkgPath = path.join(current, 'package.json');
    if (fs.existsSync(pkgPath) && fs.statSync(pkgPath).isFile()) {
      try {
        const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as unknown;
        if (isPlainObject(parsed) && parsed.vigia !== undefined) {
          return pkgPath;
        }
      } catch {
        // Ignore malformed package.json during discovery; explicit load still validates.
      }
    }

    const parent = path.dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
}

/**
 * Loads configuration from an explicit path or auto-discovers from `cwd`.
 */
export function loadConfig(options: { configPath?: string; cwd?: string } = {}): LoadedConfig {
  const targetPath = options.configPath
    ? path.resolve(options.configPath)
    : discoverConfigPath(options.cwd ?? process.cwd());

  if (!targetPath) {
    return { config: {} };
  }

  if (!fs.existsSync(targetPath)) {
    throw new VigiaConfigError(`Configuration file not found: ${targetPath}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new VigiaConfigError(`Failed to parse JSON in ${targetPath}: ${detail}`);
  }

  if (path.basename(targetPath) === 'package.json') {
    if (!isPlainObject(parsed) || parsed.vigia === undefined) {
      throw new VigiaConfigError(`"vigia" section not found in ${targetPath}.`);
    }
    return {
      config: validateConfig(parsed.vigia, `${targetPath}#vigia`),
      configPath: targetPath,
    };
  }

  return {
    config: validateConfig(parsed, targetPath),
    configPath: targetPath,
  };
}

/**
 * Converts a simplified glob pattern (`*`, `**`, `?`) into a RegExp matching
 * POSIX-normalized relative paths.
 */
export function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/g, '/').replace(/^\.\//, '');
  let regex = '^';

  for (let i = 0; i < normalized.length; i += 1) {
    const char = normalized[i]!;
    if (char === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regex += '(?:.*/)?';
          i += 2;
        } else {
          regex += '.*';
          i += 1;
        }
      } else {
        regex += '[^/]*';
      }
    } else if (char === '?') {
      regex += '[^/]';
    } else if ('\\^$.|+()[]{}'.includes(char)) {
      regex += `\\${char}`;
    } else {
      regex += char;
    }
  }

  regex += '$';
  return new RegExp(regex);
}

/**
 * Checks whether `filePath` matches any glob in `patterns`, evaluating both
 * the full POSIX path and the path relative to `rootDir` (if provided).
 */
export function matchesAnyGlob(
  filePath: string,
  patterns: readonly string[],
  rootDir?: string,
): boolean {
  if (patterns.length === 0) return false;

  const normalizedFull = filePath.replace(/\\/g, '/').replace(/^\.\//, '');
  const candidates = new Set<string>([normalizedFull, path.posix.basename(normalizedFull)]);

  if (rootDir) {
    const rel = path.relative(path.resolve(rootDir), path.resolve(filePath)).replace(/\\/g, '/');
    if (rel && !rel.startsWith('..')) {
      candidates.add(rel.replace(/^\.\//, ''));
    }
  }

  const regexes = patterns.map(globToRegExp);
  for (const candidate of candidates) {
    if (regexes.some((rx) => rx.test(candidate))) {
      return true;
    }
  }

  return false;
}

/**
 * Resolves the active AST rules, disabled rule IDs, and severity overrides
 * from `VigiaConfig` plus CLI overrides.
 */
export function resolveRulePolicy(
  config: VigiaConfig = {},
  overrides: RulePolicyOverrides = {},
): ResolvedRulePolicy {
  const knownCatalogIds = new Set(RULE_CATALOG.map((entry) => entry.id));
  const disabledRules = new Set<string>();
  const severityOverrides = new Map<string, Severity>();
  const unknownRules = new Set<string>();

  function trackUnknown(ruleId: string): void {
    if (!knownCatalogIds.has(ruleId) && !NON_CATALOG_RULES.has(ruleId)) {
      unknownRules.add(ruleId);
    }
  }

  if (config.rules) {
    for (const [ruleId, setting] of Object.entries(config.rules)) {
      trackUnknown(ruleId);
      if (setting === false || setting === 'off') {
        disabledRules.add(ruleId);
      } else if (setting === 'P1' || setting === 'P2' || setting === 'P3') {
        disabledRules.delete(ruleId);
        severityOverrides.set(ruleId, setting);
      } else {
        disabledRules.delete(ruleId);
      }
    }
  }

  for (const ruleId of overrides.enableRules ?? []) {
    const trimmed = ruleId.trim();
    if (!trimmed) continue;
    trackUnknown(trimmed);
    disabledRules.delete(trimmed);
  }

  for (const ruleId of overrides.disableRules ?? []) {
    const trimmed = ruleId.trim();
    if (!trimmed) continue;
    trackUnknown(trimmed);
    disabledRules.add(trimmed);
  }

  const onlySet =
    overrides.onlyRules && overrides.onlyRules.length > 0
      ? new Set(overrides.onlyRules.map((id) => id.trim()).filter(Boolean))
      : null;

  if (onlySet) {
    for (const ruleId of onlySet) {
      trackUnknown(ruleId);
    }
    for (const entry of RULE_CATALOG) {
      if (!onlySet.has(entry.id)) {
        disabledRules.add(entry.id);
      }
    }
    for (const nonCatalogId of NON_CATALOG_RULES) {
      if (!onlySet.has(nonCatalogId)) {
        disabledRules.add(nonCatalogId);
      }
    }
  }

  const activeRules = RULE_CATALOG.filter((entry) => !disabledRules.has(entry.id)).map(
    (entry) => entry.rule,
  );

  return {
    activeRules,
    severityOverrides,
    disabledRules,
    unknownRules: [...unknownRules].sort(),
  };
}

/**
 * Applies configured severity overrides to a list of findings without mutating inputs.
 */
export function applySeverityOverrides(
  findings: readonly Finding[],
  overrides: ReadonlyMap<string, Severity>,
): Finding[] {
  if (overrides.size === 0) {
    return [...findings];
  }
  return findings.map((f) => {
    const override = overrides.get(f.rule);
    return override && override !== f.severity ? { ...f, severity: override } : f;
  });
}
