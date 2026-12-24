export { analyzeFiles, analyzeSource, collectTestFiles, isTestFile } from './analyze';
export type { AnalyzeOptions, AnalyzeSourceOptions } from './analyze';
export {
  VigiaBaselineError,
  createBaseline,
  diffBaseline,
  loadBaseline,
  saveBaseline,
} from './baseline';
export type {
  BaselineDiffResult,
  BaselineEntry,
  BaselineOptions,
  VigiaBaseline,
} from './baseline';
export {
  CONFIG_FILENAMES,
  VigiaConfigError,
  applySeverityOverrides,
  discoverConfigPath,
  globToRegExp,
  loadConfig,
  matchesAnyGlob,
  resolveRulePolicy,
  validateConfig,
} from './config';
export type {
  LoadedConfig,
  ResolvedRulePolicy,
  RulePolicyOverrides,
  RuleSetting,
  VigiaConfig,
} from './config';
export { applySuppressions, extractSuppressions } from './suppressions';
export type { InlineSuppression } from './suppressions';
export {
  countBySeverity,
  formatGithubAnnotations,
  renderCodeframeSnippet,
  renderExecutiveTable,
  renderJson,
  renderJunitXml,
  renderReport,
  renderRuleCatalog,
  renderTerminalReport,
} from './report';
export type {
  CodeframeOptions,
  JsonReport,
  JunitOptions,
  RuleCatalogEntrySummary,
} from './report';
export { parseArgs, resolveFailOn, resolveMinScore, runCli, shouldFail } from './cli';
export type { Args, CliRunResult, FailOnSeverity } from './cli';
export { renderSarif, validateSarifCompliance } from './sarif';
export {
  DEFAULT_SCORE_WEIGHTS,
  computeSuiteHealthScore,
  formatHealthBadge,
  gradeFromScore,
} from './score';
export type {
  FileHealthScore,
  HealthGrade,
  ScoreOptions,
  ScoreWeights,
  SeverityCounts,
  SuiteHealthScore,
} from './score';
export {
  RULE_CATALOG,
  assertionInCatch,
  asyncCallbackInSyncIterator,
  asyncTestWithDoneCallback,
  broadErrorAssertion,
  conditionalAssertion,
  duplicateTestTitle,
  earlyReturnBeforeAssertion,
  expectWithoutMatcher,
  floatingTimerAssertion,
  focusedTest,
  getRuleById,
  hardcodedSleepInTest,
  identicalExpression,
  missingAwait,
  mockWithoutAssertion,
  mutableClockWithoutFakeTimers,
  negatedToThrowWithArgument,
  noAssertion,
  nonDeterministicTestInput,
  redundantBooleanAssertion,
  referenceEqualityOnLiteral,
  rules,
  sharedMutableTestState,
  skippedTest,
  spyNotRestored,
  swallowedAssertionError,
  tautology,
  unawaitedTestingLibraryAsync,
  uncleanedGlobalEnvMutation,
  uninvokedMatcher,
  unreturnedPromiseAssertion,
  unverifiedLoopAssertion,
  vacuousAssertion,
  weakMockCallAssertion,
} from './rules';
export type { Rule, RuleContext, RuleDescriptor } from './rules';
export type { AnalysisResult, BaselineSummary, Finding, Severity } from './types';
export type {
  SarifLog,
  SarifRun,
  SarifRule,
  SarifResult,
  SarifValidationResult,
} from './sarif';

