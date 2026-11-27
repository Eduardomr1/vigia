export { analyzeFiles, analyzeSource, collectTestFiles, isTestFile } from './analyze';
export { applySuppressions, extractSuppressions } from './suppressions';
export type { InlineSuppression } from './suppressions';
export {
  countBySeverity,
  renderCodeframeSnippet,
  renderExecutiveTable,
  renderJson,
  renderReport,
  renderRuleCatalog,
  renderTerminalReport,
} from './report';
export type { CodeframeOptions, JsonReport, RuleCatalogEntrySummary } from './report';
export { parseArgs, resolveFailOn, runCli, shouldFail } from './cli';
export type { Args, CliRunResult, FailOnSeverity } from './cli';
export { renderSarif, validateSarifCompliance } from './sarif';
export {
  RULE_CATALOG,
  assertionInCatch,
  asyncCallbackInSyncIterator,
  conditionalAssertion,
  duplicateTestTitle,
  expectWithoutMatcher,
  floatingTimerAssertion,
  focusedTest,
  getRuleById,
  identicalExpression,
  missingAwait,
  mockWithoutAssertion,
  noAssertion,
  nonDeterministicTestInput,
  redundantBooleanAssertion,
  referenceEqualityOnLiteral,
  rules,
  sharedMutableTestState,
  skippedTest,
  swallowedAssertionError,
  tautology,
  uninvokedMatcher,
  unreturnedPromiseAssertion,
  vacuousAssertion,
} from './rules';
export type { Rule, RuleContext, RuleDescriptor } from './rules';
export type { AnalysisResult, Finding, Severity } from './types';
export type {
  SarifLog,
  SarifRun,
  SarifRule,
  SarifResult,
  SarifValidationResult,
} from './sarif';

