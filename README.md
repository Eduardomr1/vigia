# Vigía

**A GitHub Action that flags tests which pass without verifying anything.**

A green suite is not the same as a tested codebase. Vigía reads the test files touched by a pull request, finds the ones that can never fail, and comments on the exact line — before the branch merges and the false confidence becomes permanent.

[![CI](https://github.com/eduardo-mr1/vigia/actions/workflows/ci.yml/badge.svg)](https://github.com/eduardo-mr1/vigia/actions)
[![Marketplace](https://img.shields.io/badge/marketplace-vig%C3%ADa--assertion--guard-blue?logo=github)](https://github.com/marketplace/actions/vigia-assertion-guard)
![SARIF 2.1.0](https://img.shields.io/badge/SARIF-OASIS%20v2.1.0-blueviolet)
![Code Scanning](https://img.shields.io/badge/security-code%20scanning-success)
![License](https://img.shields.io/badge/license-MIT-green)

---

## The problem

Every team has this test:

```js
it('creates the order', async () => {
  const order = await createOrder(payload)
  // ...and nothing else
})
```

It runs. It passes. It goes green on every commit for two years. It verifies nothing.

Coverage tools won't catch it — the line *was* executed. Code review won't catch it either, because reviewers read the diff for what it says, not for what it forgot to say. So the suite grows, the number goes up, and the confidence it buys is partly fictional.

Vigía is the check for that specific blind spot.

---

## Demo

![Vigía flagging six assertion-free tests in one file](docs/demo.gif)

Real output from `node dist/cli.js ejemplo` against the fixture in this repo — nothing staged.

---

## What it detects

Thirty-two AST-powered checks (plus cross-file orphan negative assertion analysis), all built on the same idea: a test that can't fail is worse than no test, because it occupies the place of one that would.

| Rule | Severity | Example |
|---|---|---|
| **No assertion** | P1 | A test body that never calls an assertion |
| **`expect()` without a matcher** | P1 | `expect(result)` with no `.toBe(...)` chained after it |
| **Uninvoked matcher** | P1 | `expect(user).toBeDefined;` without invoking `()` — passes silently as a property access |
| **Reference equality on literal** | P1 | `expect(res).toBe({})` or `expect(items).toBe([])` checking memory identity instead of deep equality |
| **Unreturned promise assertion** | P1 | `fetch().then(r => { expect(r)... })` unreturned in synchronous test — completes before promise runs |
| **Swallowed assertion error** | P1 | `try { expect(res).toBe(200); } catch (e) { console.error(e); }` or `expect(p).resolves.toBe(1).catch(() => {})` — silently swallows `AssertionError` and passes green |
| **Async callback in sync iterator** | P1 | `items.forEach(async (x) => { expect(await check(x)).toBe(true); })` or uncollected `items.map(async ...)` — synchronous iterators never await promises |
| **Async test with `done` callback** | P1 | `it('...', async (done) => { ... })` mixing `async` and a `done`/`cb` parameter — hangs Jest/Vitest/Mocha or triggers double-resolution races |
| **Tautology** | P1 | `expect(true).toBe(true)`, comparing a literal to itself |
| **Identical expression** | P1 | `expect(user.id).toBe(user.id)`, comparing an expression to itself |
| **Floating timer assertion** | P1 | `setTimeout(() => { expect(...); })` without awaiting or fake timer advance |
| **Vacuous assertion** | P1 | `expect({}).toBeTruthy()` or `expect([]).toBeDefined()` checking truthiness on object literals |
| **Missing `await`** | P1 | `expect(promise).rejects.toThrow()` with no `await` — the test ends before the promise settles |
| **Unawaited Testing Library async** | P1 | `waitFor(...)` without `await` or `expect(screen.findByText(...)).toBeTruthy()` — asserts on a pending Promise |
| **Assertion in `catch`** | P1 | `try { await op(); } catch (e) { expect(e)... }` without a failure guard in `try` — passes silently if `op()` never throws |
| **Negated `toThrow` with argument** | P1 | `expect(fn).not.toThrow(CustomError)` or `expect(p).rejects.not.toThrowError(/msg/)` — passes silently when any other unexpected error is thrown |
| **Early return before assertion** | P1 | `if (!user) return; expect(user.active).toBe(true);` — returns cleanly before any assertion runs without `expect.hasAssertions()` |
| **Focused test (`.only`)** | P1 | `it.only(...)` silently skips the rest of the suite in CI |
| **Conditional assertion** | P2 | `if (ready) expect(user).toBe(...)` without `expect.hasAssertions()` guard — passes if condition is false |
| **Unverified loop assertion** | P2 | Every assertion in a test lives inside `for`/`for...of`/`for...in`/`while`/`.forEach()`/`.map()` over a dynamic collection with no non-empty guard or assertion plan — passes silently when empty |
| **Broad error assertion** | P2 | `expect(fn).toThrow()` / `expect(p).rejects.toThrowError()` with zero arguments, or `assert.throws(fn)` / `assert.rejects(p)` without an error matcher — passes even on unexpected `TypeError`/`ReferenceError` |
| **Duplicate test title** | P2 | Multiple tests sharing identical title in the same describe scope |
| **Mock without assertion** | P2 | `jest.spyOn()` or `vi.spyOn()` created in test but never verified with `expect()` |
| **Weak mock call assertion** | P2 | `expect(spy).toHaveBeenCalled()` / `.toBeCalled()` without `.toHaveBeenCalledWith(...)` or `.toHaveBeenCalledTimes(...)` — passes even with wrong arguments or excess calls |
| **Spy not restored** | P2 | `jest.spyOn(...)` or `vi.spyOn(...)` created in a test file that never restores spies via `.mockRestore()` or `jest.restoreAllMocks()` / `vi.restoreAllMocks()` — leaks mocked behavior into subsequent tests |
| **Non-deterministic test input** | P2 | `expect(Date.now()).toBe(...)` or `expect(Math.random()).toBeLessThan(1)` without fake timers or randomness mocking |
| **Mutable clock without fake timers** | P2 | `expect(performance.now()).toBeLessThan(100)` or `if (Date.now() > deadline)` inside tests without `useFakeTimers()` / `setSystemTime()` |
| **Shared mutable test state** | P2 | Module- or `describe`-scoped `let` mutated across multiple `it`/`test` bodies without `beforeEach`/`afterEach` reset |
| **Uncleaned global / env mutation** | P2 | Direct `process.env.*`, `globalThis.*`/`global.*`/`window.*`, `process.chdir(...)`, or built-in `.prototype` mutations inside tests or setup hooks without `afterEach`/`afterAll`/`after`, `vi.unstubAllEnvs()`, `jest.resetModules()`, `try..finally` rollback, or snapshot restoration |
| **Hardcoded sleep in test** | P2 | `await new Promise(r => setTimeout(r, 500))`, `await sleep(1000)`, `await delay(250)`, `page.waitForTimeout(300)`, or `cy.wait(400)` without fake timers — slows CI and introduces timing flakiness (0ms macrotask flushes are ignored) |
| **Redundant boolean assertion** | P2 | `expect(a === b).toBe(true)` — hides diffs; should be `expect(a).toBe(b)` |
| **Skipped test** | P3 | `it.skip` / `xit` left behind past its reason for existing |
| **Orphan negative assertion** | P1 / P2 | `queryByTestId('x')` expected to be null/absent, but `"x"` never appears anywhere in the source — the assertion can't fail because the thing it denies doesn't exist |

The first thirty-two run on any Jest or Vitest test file, with native support for Cypress (`.should()`, `.and()`), Chai (`assert.*`), Playwright's async locator matchers (`toBeVisible`, `toHaveText`, etc.), and user-configured custom assertion helpers (`assertionHelpers` / `--assertion-helper`). Every AST rule is registered in `RULE_CATALOG` and can be resolved programmatically via `getRuleById(id)`. The orphan negative check needs `--src` pointed at your source root, and also reads Maestro YAML flows for the same defect in E2E specs.

### Inline Suppressions

When a rule violation is an intentional edge-case or benchmark test, suppress it cleanly on the line immediately preceding the test or assertion:

```ts
// vigia-ignore-next-line duplicate-test-title -- intentional duplicate snapshot test
it('renders card', () => { ... });
```

Vigía requires a non-empty justification (`-- <reason>`). Orphan or unjustified suppressions are flagged as `unused-suppression` (P3) or `unjustified-suppression` (P2) to keep the test suite disciplined.

### Executive PR Reports, Terminal Codeframes, JSON, GitHub Annotations & SARIF Code Scanning

- **Terminal Codeframe Snippets**: Default terminal output renders `+/- 1` line context with a `>` line marker and `^` column caret at the exact offending AST node (`renderCodeframeSnippet`), alongside `--quiet` / `-q` (P1-only CI gate) and `--list-rules` (prints the full `RULE_CATALOG` as a formatted table, Markdown, or JSON).
- **Executive Markdown Table**: Emits GitHub PR comments with an executive summary table and file-by-file triage actions (`--format markdown`).
- **GitHub Actions Workflow Annotations**: Emits native `::error` (P1), `::warning` (P2), and `::notice` (P3) workflow commands with normalized paths and properly escaped properties/messages for inline PR diff annotations (`--format github` / `formatGithubAnnotations`).
- **JUnit XML Test Reports**: Emits standard `<testsuites>` / `<testsuite>` XML grouped by file with XML escaping and embedded `vigia.healthScore` / `vigia.healthGrade` properties for Jenkins, GitLab CI, CircleCI, and Azure DevOps (`--format junit` / `renderJunitXml`).
- **Suite Health Score & `--min-score` Gate**: Computes a weighted 0–100 health score, letter grade (`A`–`F`), clean-file ratio, and worst-first per-file ranking (`computeSuiteHealthScore` / `formatHealthBadge`), enforceable in CI via `--min-score <0-100>` or `"minScore"` in config.
- **Structured JSON**: Machine-readable findings and severity totals for custom pipelines (`--format json`).
- **OASIS SARIF v2.1.0 (v1.11.0)**: Native integration with GitHub Code Scanning alerts covering every rule in `RULE_CATALOG` (`--format sarif -o results.sarif`).

### Configuration & Baseline Ratchet (v1.11.0)

Vigía auto-discovers `.vigiarc.json`, `vigia.config.json`, or a `"vigia"` block in `package.json` (or accepts `--config <file>`):

```json
{
  "sourceRoot": "src",
  "failOn": "P1",
  "maxFindings": 0,
  "minScore": 85,
  "ignore": ["**/fixtures/**", "e2e/legacy/**"],
  "assertionHelpers": ["assertValidOrder", "testUtils.verifyPayload"],
  "rules": {
    "skipped-test": "off",
    "conditional-assertion": "P1"
  },
  "baseline": ".vigia-baseline.json"
}
```

- **Rule policy & CLI overrides**: Disable or elevate rules per project, or override ad-hoc via `--disable-rule`, `--enable-rule`, `--only-rules`, `--assertion-helper`, `--max-findings`, and `--ignore`.
- **Baseline ratchet mode**: Adopt Vigía on legacy suites without fixing every historical issue on day one. Run `--update-baseline` to capture deterministic SHA-256 fingerprints tolerant to line shifts, then pass `--baseline <file>` (or set `"baseline"` in config) so CI fails only on **new** findings while tracking resolved debt.

---

## Architecture & AST Pipeline

> 📖 **Deep-Dive Specification:** See [docs/arquitectura/README.md](../docs/arquitectura/README.md) and [docs/arquitectura/vigia-ast-pipeline.md](../docs/arquitectura/vigia-ast-pipeline.md) for full static analysis and SARIF export details.

```mermaid
flowchart LR
    subgraph Trigger["1. Input & Context"]
        PR["Pull Request / Git Diff<br/>(changed-only: true)"]
        CLI["CLI Command<br/>vigia [path] --src [dir]"]
        Files["Test Files<br/>*.spec.ts, *.test.js, *.yaml"]
    end

    subgraph AST_Parser["2. Syntax Parsing (AST)"]
        TSCompiler["TypeScript Compiler API<br/>ts.createSourceFile()"]
        AST["Abstract Syntax Tree (AST)<br/>SourceFile ➔ Block ➔ CallExpressions"]
        OrphanCollector["Identifier Collector<br/>collectKnownIds(sourceRoot)"]
    end

    subgraph Rule_Engine["3. Semantic Rule Engine (rules.ts · 32 AST Rules)"]
        direction TB
        Catalog["RULE_CATALOG & getRuleById()<br/>analyzeSource() Runner"]
        
        G1["Assertion Integrity (P1/P2)<br/>no-assertion · expect-without-matcher<br/>uninvoked-matcher · tautology<br/>identical-expression · vacuous-assertion<br/>reference-equality-on-literal · redundant-boolean"]
        G2["Async & Timer Safety (P1/P2)<br/>missing-await · unawaited-testing-library-async<br/>floating-timer-assertion · unreturned-promise-assertion<br/>async-callback-in-sync-iterator · async-test-with-done-callback<br/>hardcoded-sleep-in-test"]
        G3["Error & Control-Flow Guards (P1/P2)<br/>assertion-in-catch · swallowed-assertion-error<br/>broad-error-assertion · negated-to-throw-with-argument<br/>early-return-before-assertion · conditional-assertion<br/>unverified-loop-assertion"]
        G4["Suite & Flaky-Test Hygiene (P1/P2/P3)<br/>focused-test · skipped-test · duplicate-test-title<br/>mock-without-assertion · weak-mock-call-assertion · spy-not-restored<br/>non-deterministic-test-input · mutable-clock-without-fake-timers<br/>shared-mutable-test-state · uncleaned-global-env-mutation"]
        G5["Cross-File Check (orphan.ts · P1/P2)<br/>orphan-negative-assertion"]
        
        Catalog --- G1 & G2
        Catalog --- G3 & G4
    end

    subgraph Normalization["4. Suppressions & Normalization"]
        Suppress["Inline Suppressions (suppressions.ts)<br/>vigia-ignore-next-line + justification"]
        Findings["Normalized Findings<br/>{ rule, severity, file, line, column }"]
    end

    subgraph Outputs["5. Multi-Target Reporting"]
        StdOut["Terminal CLI<br/>(text + --fail-on threshold)"]
        PRComment["GitHub PR Comment<br/>(Markdown executive table)"]
        GHAnnot["GitHub Actions Annotations<br/>(--format github · ::error/warning/notice)"]
        JSONOut["Structured JSON<br/>(report.ts · renderJson)"]
        SARIF["OASIS SARIF v2.1.0<br/>(sarif.ts · v1.11.0)"]
        CodeScan["GitHub Code Scanning<br/>(Repository Security Alerts)"]
    end

    PR --> Files
    CLI --> Files
    Files --> TSCompiler
    CLI -.->|"If --src supplied"| OrphanCollector
    TSCompiler --> AST
    AST --> Catalog
    OrphanCollector -.->|"TestIDs Harvested"| G5
    Catalog --> Suppress
    G5 --> Findings
    Suppress --> Findings
    Findings --> StdOut
    Findings --> PRComment
    Findings --> GHAnnot
    Findings --> JSONOut
    Findings --> SARIF
    SARIF --> CodeScan
```

---

## Usage

Add one step to your workflow:

```yaml
# .github/workflows/vigia.yml
name: Vigía
on: pull_request

jobs:
  check:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write       # required to post the comment
      security-events: write     # required for GitHub Code Scanning alerts
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: eduardo-mr1/vigia@v1
        with:
          source: 'src'
```

By default it analyzes test files changed in the PR, posts a sticky comment on the PR, and exports findings to **GitHub Code Scanning** via OASIS SARIF v2.1.0.

> 📖 **Guía completa de integración CI/CD:** Consulta [docs/action.md](docs/action.md) para detalles avanzados, matrices de monorepositorios y flujos programados.

### Inputs

| Input | Default | Description |
|---|---|---|
| `path` | `.` | Directory to analyze when not limited to the PR's changed files |
| `changed-only` | `true` | Analyze only the test files touched by the PR |
| `source` | `""` | Path to your source root. Set this to enable orphan-negative-assertion detection |
| `fail-on-p1` | `true` | Fail the job when a P1 finding is present |
| `comment` | `true` | Post the report as a sticky PR comment |
| `sarif` | `true` | Generate OASIS SARIF v2.1.0 report for GitHub Code Scanning |
| `sarif-file` | `vigia-results.sarif` | Output path for the SARIF report |
| `upload-sarif` | `true` | Upload SARIF report automatically to GitHub Code Scanning |
| `category` | `vigia` | Category name for Code Scanning analysis matrix |

### Outputs

| Output | Description |
|---|---|
| `findings` | Total number of detected findings |
| `p1` | Number of P1 findings |
| `sarif-file` | Path to the generated SARIF report |

### Jest Example

```yaml
name: Test Suite (Jest)
on: [push, pull_request]

jobs:
  test:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write
      security-events: write
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v4
        with:
          node-version: 20
      - run: npm ci
      - run: npm test -- --coverage
      - uses: eduardo-mr1/vigia@v1
        with:
          source: 'src'
          fail-on-p1: 'true'
```

### Vitest Example

```yaml
name: Test Suite (Vitest)
on: [push, pull_request]

jobs:
  test:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write
      security-events: write
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v4
        with:
          node-version: 20
      - run: npm ci
      - run: npx vitest run --coverage
      - uses: eduardo-mr1/vigia@v1
        with:
          path: 'src'
          source: 'src'
          category: 'vitest-suite'
```

You can also run it as a CLI, outside of CI:

```bash
npx vigia src/**/*.test.ts --src src --format markdown
npx vigia src --format github
npx vigia src --format sarif -o results.sarif
npx vigia src --format json -o vigia-report.json
npx vigia src --quiet
npx vigia --list-rules --format json
npx vigia src --fail-on p2 --disable-rule skipped-test
npx vigia src --max-findings 5
npx vigia src --assertion-helper assertValidOrder,testUtils.verifyPayload
npx vigia src --update-baseline --baseline .vigia-baseline.json
npx vigia src --baseline .vigia-baseline.json
```

---

## How it works

Vigía parses every test file with the TypeScript compiler API (`ts.createSourceFile`) instead of matching text — an `expect` inside a comment or a string literal isn't an assertion, and only the syntax tree can tell the difference. For every `it`/`test` block (including chained forms like `it.skip.each`), it walks the body looking for a call that can actually fail: `expect(...)`, `.should()`/`.and()` (Cypress), or `assert.*` (Chai).

The orphan-negative-assertion check works differently: it scans your **source** for every `testID` / `data-testid` literal and template prefix (`` testID={`gasto-${id}`} `` → prefix `gasto-`), then cross-references every negative assertion in your **tests** (`expect(queryByTestId('x')).toBeNull()`, or `assertNotVisible` in a Maestro flow) against that set. An identifier the source can never produce means the assertion passes by definition — it isn't testing absence, it's testing a typo.

Written in TypeScript. Vigía never executes your tests — it only reads them, so it stays fast even on large suites.

---

## Vigía tests itself

The tool that polices assertions isn't exempt from them: **481 tests across 8 suites**, every rule covered by both a positive and a negative fixture, and a dedicated `self-check` CI job that runs Vigía against its own `src/` on every push.

```bash
npm test              # 481 tests
node dist/cli.js src  # Vigía, on Vigía
```

`ejemplo/carrito.test.ts` is a live fixture with all six static-analysis defects in one small file — a shopping-cart test suite that's fully green in Jest and verifies nothing:

```
$ node dist/cli.js ejemplo

ejemplo/carrito.test.ts:8:3   P1  no-assertion            Test "calculates the total" contains no assertion.
ejemplo/carrito.test.ts:14:5  P1  expect-without-matcher  expect() with no matcher chained.
ejemplo/carrito.test.ts:18:5  P1  tautology               expect(true) compared against itself.
ejemplo/carrito.test.ts:21:3  P3  skipped-test            "validates an expired coupon" is skipped.
ejemplo/carrito.test.ts:25:3  P1  focused-test            "adds tax" uses .only: the rest of the suite doesn't run.
ejemplo/carrito.test.ts:31:5  P1  missing-await           expect(...).rejects with no await: the test ends before checking anything.

6 finding(s): 5 P1, 0 P2, 1 P3
```

---

## Limitations

Worth stating plainly, because a linter you can't trust is worse than none:

- **It reasons about structure, not meaning.** A test with one weak assertion passes Vigía and still proves little. Vigía raises the floor; it doesn't measure quality.
- **Custom assertion helpers** that wrap `expect` internally are not inferred automatically across files — register them in `assertionHelpers` (config) or `--assertion-helper` (CLI) so all assertion-aware rules recognize them.
- **Only JavaScript and TypeScript**, plus Maestro YAML flows for the orphan-assertion check.
- **Not yet run against a real production PR stream.** It's fully built and fully tested against its own fixtures; the next milestone is piloting it on a live repository.

---

## Why I built it

I lead QA for a mobile product where a passing suite is the gate before release. The case that triggered this: an E2E flow asserted that an element was *not* visible — using an identifier the app never actually generates. The assertion passed on every run, for weeks, without checking anything. A test that verifies nothing doesn't just fail to catch a bug; it actively hides that the case was never covered, which is worse than having no test at all. Reviewers miss this pattern consistently, and no existing tool was looking for it. So I wrote the one that does.

---

## License

MIT — see [LICENSE](LICENSE).
