# Vigía

Static analysis of JavaScript and TypeScript test suites to catch tests that pass without actually verifying behavior.

## Language

### Analysis & Findings

**Test Defect**:
A structural flaw inside a test that allows it to pass vacuously, silently skip assertions, leak state across tests, or depend on non-deterministic timing.
_Avoid_: Test smell, lint warning, bug

**Rule**:
A named static check in the **Rule Catalog** targeting one specific **Test Defect** pattern, assigned a fixed **Severity** (`P1`, `P2`, or `P3`).
_Avoid_: Lint rule, check, inspector

**Rule Catalog**:
The canonical registry of all active **Rules** supported by Vigía, used to drive analysis, CLI listing, configuration validation, and SARIF reporting.
_Avoid_: Rule list, registry map

**Finding**:
A single reported occurrence of a **Rule** violation anchored to a 1-based file line and column, paired with an actionable remediation hint.
_Avoid_: Diagnostic, error, warning, issue

**Severity**:
The risk tier of a **Finding**: `P1` for tests that cannot fail or silently drop checks, `P2` for weak or leaky assertions, and `P3` for hygiene issues such as lingering skipped tests.
_Avoid_: Priority, level

**Orphan Negative Assertion**:
A test assertion verifying that an identifier (such as a `testId`) is absent from the UI when that identifier never appears anywhere in the production source tree.
_Avoid_: Dead selector, stale assertion

### Adoption & CI Gates

**Baseline**:
A persisted snapshot of historical **Finding** fingerprints tolerant to line shifts, allowing a legacy suite to fail CI only on newly introduced **Test Defects** while tracking resolved debt.
_Avoid_: Snapshot, allowlist, ignore file

**Inline Suppression**:
An explicit source-code comment (`vigia-ignore` or `vigia-ignore-next-line`) silencing a named **Rule** on a justified line or test block.
_Avoid_: Disable comment, pragma, override

**Assertion Helper**:
A project-defined helper function declared in configuration so **Rules** recognize it as performing real assertions rather than flagging the calling test as assertion-free.
_Avoid_: Custom matcher, test utility

**Suite Health Score**:
A 0–100 summary score and letter grade derived from weighted **Finding** severities across analyzed files, usable as a CI quality threshold (`minScore`).
_Avoid_: Quality metric, pass score
