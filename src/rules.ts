/**
 * Rules that detect tests incapable of failing.
 *
 * They all start from the same principle: a test that can't fail is worse
 * than no test at all, because it occupies the place of one that would
 * actually verify something and earns confidence nobody has won.
 *
 * The analysis uses the TypeScript AST instead of regular expressions: an
 * `expect` inside a comment or a string isn't an assertion, and only the
 * syntax tree tells the difference.
 */

import ts from 'typescript';

import type { Finding, Severity } from './types';

const TEST_NAMES = new Set(['it', 'test']);
const SUITE_NAMES = new Set(['describe']);

export interface RuleContext {
  readonly file: string;
  readonly source: ts.SourceFile;
  /** Optional custom assertion helper names/dotted paths configured by the user. */
  readonly assertionHelpers?: ReadonlySet<string>;
}

export type Rule = (context: RuleContext) => Finding[];

/** Converts an AST position into a 1-based line and column. */
function locate(source: ts.SourceFile, node: ts.Node): { line: number; column: number } {
  const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
  return { line: line + 1, column: character + 1 };
}

function finding(
  context: RuleContext,
  node: ts.Node,
  rule: string,
  severity: Severity,
  message: string,
  hint: string,
): Finding {
  return { rule, severity, file: context.file, ...locate(context.source, node), message, hint };
}

/** Invoked name, following chains like `it.each(...)` or `describe.skip`. */
function calleeName(expression: ts.Expression): string | null {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return calleeName(expression.expression);
  if (ts.isCallExpression(expression)) return calleeName(expression.expression);
  if (ts.isTaggedTemplateExpression(expression)) return calleeName(expression.tag);
  return null;
}

/** Chained modifiers: `it.skip.each` returns ['skip', 'each']. */
function modifiers(expression: ts.Expression): string[] {
  if (ts.isPropertyAccessExpression(expression)) {
    return [...modifiers(expression.expression), expression.name.text];
  }
  if (ts.isCallExpression(expression)) return modifiers(expression.expression);
  return [];
}

function isTestCall(node: ts.Node): node is ts.CallExpression {
  if (!ts.isCallExpression(node)) return false;
  const name = calleeName(node.expression);
  return name !== null && (TEST_NAMES.has(name) || name === 'xit' || name === 'xtest');
}

function isSuiteCall(node: ts.Node): node is ts.CallExpression {
  if (!ts.isCallExpression(node)) return false;
  const name = calleeName(node.expression);
  return name !== null && (SUITE_NAMES.has(name) || name === 'xdescribe');
}

function titleOf(call: ts.CallExpression): string {
  const first = call.arguments[0];
  if (first && ts.isStringLiteralLike(first)) return first.text;
  return '(untitled)';
}

function bodyOf(call: ts.CallExpression): ts.Node | null {
  for (const argument of call.arguments) {
    if (ts.isArrowFunction(argument) || ts.isFunctionExpression(argument)) {
      return argument.body;
    }
  }
  return null;
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  node.forEachChild((child) => walk(child, visit));
}

/**
 * Assertion forms recognized beyond `expect`.
 *
 * Cypress asserts with `.should()` and `.and()`; Chai also offers `assert.*`.
 * Without this, every Cypress test would be reported as "no assertion": a
 * false positive that would make the tool unusable on those projects.
 */
const ASSERTION_METHODS = new Set(['should', 'and']);

/** Extracts a dotted identifier path such as `expect` or `helpers.assertOk`. */
function dottedCalleePath(expression: ts.Expression): string | null {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) {
    const base = dottedCalleePath(expression.expression);
    return base ? `${base}.${expression.name.text}` : null;
  }
  return null;
}

/** Does the node contain at least one assertion, in any of its forms? */
function containsAssertion(node: ts.Node, assertionHelpers?: ReadonlySet<string>): boolean {
  let found = false;

  walk(node, (current) => {
    if (found || !ts.isCallExpression(current)) return;
    if (isAssertionCallNode(current, assertionHelpers)) {
      found = true;
    }
  });

  return found;
}

// ---------------------------------------------------------------- rules

/** A test with no `expect` always passes: it verifies nothing. */
export const noAssertion: Rule = (context) => {
  const findings: Finding[] = [];

  walk(context.source, (node) => {
    if (!isTestCall(node)) return;
    const body = bodyOf(node);
    if (!body || containsAssertion(body, context.assertionHelpers)) return;

    findings.push(
      finding(
        context,
        node,
        'no-assertion',
        'P1',
        `Test "${titleOf(node)}" contains no assertion.`,
        'Add an expect, or delete the test: right now it passes even if the code is broken.',
      ),
    );
  });

  return findings;
};

/** `expect(x)` with no matcher chained checks nothing. */
export const expectWithoutMatcher: Rule = (context) => {
  const findings: Finding[] = [];

  walk(context.source, (node) => {
    if (!ts.isExpressionStatement(node)) return;
    const { expression } = node;
    if (!ts.isCallExpression(expression)) return;
    if (calleeName(expression.expression) !== 'expect') return;
    // A useful expect always shows up inside a property access
    // (expect(x).toBe), never as a bare statement.
    if (!ts.isIdentifier(expression.expression)) return;

    findings.push(
      finding(
        context,
        node,
        'expect-without-matcher',
        'P1',
        'expect() with no matcher chained.',
        'Chain a matcher, e.g. .toBe(...) or .toHaveLength(...).',
      ),
    );
  });

  return findings;
};

/** Comparing a literal against itself checks the language, not the code. */
export const tautology: Rule = (context) => {
  const findings: Finding[] = [];

  walk(context.source, (node) => {
    if (!ts.isCallExpression(node)) return;
    if (!ts.isPropertyAccessExpression(node.expression)) return;

    const matcher = node.expression.name.text;
    if (matcher !== 'toBe' && matcher !== 'toEqual' && matcher !== 'toStrictEqual') return;

    const receiver = node.expression.expression;
    if (!ts.isCallExpression(receiver)) return;
    if (calleeName(receiver.expression) !== 'expect') return;

    const actual = receiver.arguments[0];
    const expected = node.arguments[0];
    if (!actual || !expected) return;
    if (!isLiteral(actual) || !isLiteral(expected)) return;
    if (actual.getText(context.source) !== expected.getText(context.source)) return;

    findings.push(
      finding(
        context,
        node,
        'tautology',
        'P1',
        `expect(${actual.getText(context.source)}) compared against itself.`,
        'Compare the result of the code under test, not a literal against itself.',
      ),
    );
  });

  return findings;
};

function isLiteral(node: ts.Node): boolean {
  return (
    ts.isStringLiteralLike(node) ||
    ts.isNumericLiteral(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    node.kind === ts.SyntaxKind.NullKeyword
  );
}

function capitalize(str: string): string {
  if (!str) return '';
  return str.charAt(0).toUpperCase() + str.slice(1);
}

function singularize(str: string): string {
  if (str.endsWith('ies')) return str.slice(0, -3) + 'y';
  if (str.endsWith('ses')) return str.slice(0, -2);
  if (str.endsWith('s') && !str.endsWith('ss')) return str.slice(0, -1);
  return str;
}

interface ParsedIdenticalAssertion {
  readonly actual: ts.Expression;
  readonly expected: ts.Expression;
  readonly matcher: string;
  readonly asyncModifier?: string | undefined;
  readonly isChaiAssert?: boolean | undefined;
}

function parseIdenticalAssertion(node: ts.CallExpression): ParsedIdenticalAssertion | null {
  // Pattern 1: expect(actual).toBe(expected) or expect(actual).resolves.toBe(expected)
  if (ts.isPropertyAccessExpression(node.expression)) {
    const matcher = node.expression.name.text;
    if (matcher === 'toBe' || matcher === 'toEqual' || matcher === 'toStrictEqual') {
      let receiver: ts.Expression = node.expression.expression;
      let asyncModifier: string | undefined;

      if (
        ts.isPropertyAccessExpression(receiver) &&
        (receiver.name.text === 'resolves' || receiver.name.text === 'rejects')
      ) {
        asyncModifier = receiver.name.text;
        receiver = receiver.expression;
      }

      if (ts.isCallExpression(receiver) && calleeName(receiver.expression) === 'expect') {
        const actual = receiver.arguments[0];
        const expected = node.arguments[0];
        if (actual && expected) {
          return { actual, expected, matcher, asyncModifier, isChaiAssert: false };
        }
      }
    }
  }

  // Pattern 2: Chai assert.equal(actual, expected) / assert.strictEqual / assert.deepEqual
  if (
    ts.isPropertyAccessExpression(node.expression) &&
    ts.isIdentifier(node.expression.expression) &&
    node.expression.expression.text === 'assert'
  ) {
    const matcher = node.expression.name.text;
    if (matcher === 'equal' || matcher === 'strictEqual' || matcher === 'deepEqual') {
      const actual = node.arguments[0];
      const expected = node.arguments[1];
      if (actual && expected) {
        return { actual, expected, matcher, isChaiAssert: true };
      }
    }
  }

  return null;
}

function getIdenticalExpressionHint(
  actualNode: ts.Expression,
  matcher: string,
  source: ts.SourceFile,
  asyncModifier?: string,
  isChaiAssert?: boolean,
): string {
  const actualText = actualNode.getText(source).replace(/\s+/g, ' ').trim();
  const formatFix = (replacement: string) => {
    if (isChaiAssert) {
      return `assert.${matcher}(${actualText}, ${replacement})`;
    }
    const prefix = asyncModifier
      ? `expect(${actualText}).${asyncModifier}`
      : `expect(${actualText})`;
    return `${prefix}.${matcher}(${replacement})`;
  };

  // 1. PropertyAccessExpression (e.g., user.id, data.status, response.data.items, actualUser.id)
  if (ts.isPropertyAccessExpression(actualNode)) {
    const propName = actualNode.name.text;
    const objExpr = actualNode.expression;
    const objText = objExpr.getText(source).replace(/\s+/g, ' ').trim();

    // If the object name starts or ends with 'actual' (e.g. actualUser.id or actual.id)
    if (objText.startsWith('actual') || objText.endsWith('Actual')) {
      let suggestedObj = objText;
      if (objText === 'actual') {
        suggestedObj = 'expected';
      } else if (objText.startsWith('actual')) {
        suggestedObj = 'expected' + objText.slice(6);
      } else if (objText.endsWith('Actual')) {
        suggestedObj = objText.slice(0, -6) + 'Expected';
      }
      const fix = formatFix(`${suggestedObj}.${propName}`);
      return `Likely copy-paste error. Replace '${actualText}' with '${suggestedObj}.${propName}' (e.g. ${fix}) instead of comparing '${actualText}' with itself.`;
    }

    // Standard property access: user.id -> suggest expectedId or expectedUser.id
    const capitalizedProp = capitalize(propName);
    const shortExpected = `expected${capitalizedProp}`;
    const baseObj = objText.split('.').pop() || '';
    const objExpected = baseObj ? `expected${capitalize(baseObj)}.${propName}` : '';

    const fix1 = formatFix(shortExpected);
    const fix2 = objExpected ? formatFix(objExpected) : '';
    const examples = fix2 ? `${fix1} or ${fix2}` : fix1;

    return `Likely copy-paste error. Replace '${actualText}' with the expected value (e.g. ${examples}) instead of comparing '${actualText}' with itself.`;
  }

  // 2. Identifier (e.g., data, user, actualData, actual, total)
  if (ts.isIdentifier(actualNode)) {
    const name = actualNode.text;
    let suggestedVar = '';

    if (name === 'actual') {
      suggestedVar = 'expected';
    } else if (name.startsWith('actual') && name.length > 6) {
      suggestedVar = 'expected' + name.slice(6);
    } else if (name.endsWith('Actual')) {
      suggestedVar = name.slice(0, -6) + 'Expected';
    } else {
      suggestedVar = `expected${capitalize(name)}`;
    }

    const fix = formatFix(suggestedVar);
    return `Likely copy-paste error. Replace '${actualText}' with the expected outcome (e.g. ${fix} or a fixture/literal) instead of comparing '${actualText}' with itself.`;
  }

  // 3. CallExpression (e.g., calculateTotal(), getUser(1), service.getData())
  if (ts.isCallExpression(actualNode)) {
    const callee = actualNode.expression;
    let baseName = 'Result';

    if (ts.isIdentifier(callee)) {
      baseName = callee.text;
    } else if (ts.isPropertyAccessExpression(callee)) {
      baseName = callee.name.text;
    }

    for (const prefix of ['get', 'calculate', 'compute', 'fetch', 'find', 'create', 'build', 'load']) {
      if (baseName.startsWith(prefix) && baseName.length > prefix.length) {
        baseName = baseName.slice(prefix.length);
        break;
      }
    }

    const suggestedVar = `expected${capitalize(baseName)}`;
    const fix = formatFix(suggestedVar);
    return `Likely copy-paste error. Replace '${actualText}' with the expected result (e.g. ${fix}) instead of invoking '${actualText}' on both sides.`;
  }

  // 4. ElementAccessExpression (e.g., items[0], list[i])
  if (ts.isElementAccessExpression(actualNode)) {
    const objText = actualNode.expression.getText(source).replace(/\s+/g, ' ').trim();
    const argText = actualNode.argumentExpression
      ? actualNode.argumentExpression.getText(source).replace(/\s+/g, ' ').trim()
      : '0';

    if (objText.startsWith('actual')) {
      const suggestedObj = objText === 'actual' ? 'expected' : 'expected' + objText.slice(6);
      const fix = formatFix(`${suggestedObj}[${argText}]`);
      return `Likely copy-paste error. Replace '${actualText}' with '${suggestedObj}[${argText}]' (e.g. ${fix}) instead of comparing '${actualText}' with itself.`;
    }

    const baseName = objText.split('.').pop() || 'items';
    const singularName = singularize(baseName);
    const fix1 = formatFix(`expected${capitalize(singularName)}`);
    const fix2 = formatFix(`expected${capitalize(baseName)}[${argText}]`);

    return `Likely copy-paste error. Replace '${actualText}' with the expected element (e.g. ${fix1} or ${fix2}) instead of comparing '${actualText}' with itself.`;
  }

  // 5. BinaryExpression (e.g., a + b)
  if (ts.isBinaryExpression(actualNode)) {
    const fix = formatFix('expectedResult');
    return `Likely copy-paste error. Replace '${actualText}' with the expected calculation result (e.g. ${fix}) instead of evaluating '${actualText}' on both sides.`;
  }

  // 6. Generic fallback
  const fix = formatFix('expectedValue');
  return `Likely copy-paste error. Replace '${actualText}' with the expected outcome (e.g. ${fix}) instead of comparing '${actualText}' with itself.`;
}

/**
 * Asserting that an expression equals itself checks nothing and conceals copy-paste typos.
 * E.g., `expect(user.id).toBe(user.id)` or `expect(data.status).toEqual(data.status)`.
 */
export const identicalExpression: Rule = (context) => {
  const findings: Finding[] = [];

  walk(context.source, (node) => {
    if (!ts.isCallExpression(node)) return;

    const parsed = parseIdenticalAssertion(node);
    if (!parsed) return;

    const { actual, expected, matcher, asyncModifier, isChaiAssert } = parsed;

    let actualCleanNode = actual;
    while (ts.isParenthesizedExpression(actualCleanNode)) {
      actualCleanNode = actualCleanNode.expression;
    }

    let expectedCleanNode = expected;
    while (ts.isParenthesizedExpression(expectedCleanNode)) {
      expectedCleanNode = expectedCleanNode.expression;
    }

    // Literals are handled by the 'tautology' rule
    if (isLiteral(actualCleanNode) && isLiteral(expectedCleanNode)) return;

    const actualCleanText = actualCleanNode.getText(context.source).replace(/\s+/g, ' ').trim();
    const expectedCleanText = expectedCleanNode.getText(context.source).replace(/\s+/g, ' ').trim();
    if (actualCleanText !== expectedCleanText) return;

    const fullAssertion = isChaiAssert
      ? `assert.${matcher}(${actualCleanText}, ${expectedCleanText})`
      : asyncModifier
      ? `expect(${actualCleanText}).${asyncModifier}.${matcher}(${expectedCleanText})`
      : `expect(${actualCleanText}).${matcher}(${expectedCleanText})`;

    const message = `${fullAssertion} compares an expression against itself: likely a copy-paste error.`;
    const hint = getIdenticalExpressionHint(
      actualCleanNode,
      matcher,
      context.source,
      asyncModifier,
      isChaiAssert,
    );

    findings.push(
      finding(
        context,
        node,
        'identical-expression',
        'P1',
        message,
        hint,
      ),
    );
  });

  return findings;
};

/** A skipped test protects nothing, and gets forgotten. */
export const skippedTest: Rule = (context) => {
  const findings: Finding[] = [];

  walk(context.source, (node) => {
    if (!ts.isCallExpression(node)) return;
    if (!isTestCall(node) && !isSuiteCall(node)) return;

    const name = calleeName(node.expression);
    const chain = modifiers(node.expression);
    const omitted = chain.includes('skip') || chain.includes('todo') || name === 'xit' || name === 'xtest' || name === 'xdescribe';
    if (!omitted) return;

    findings.push(
      finding(
        context,
        node,
        'skipped-test',
        'P3',
        `"${titleOf(node)}" is skipped.`,
        'Re-enable it or delete it. A disabled test gives the illusion of coverage.',
      ),
    );
  });

  return findings;
};

/** `it.only` leaves the rest of the suite out without anyone noticing in CI. */
export const focusedTest: Rule = (context) => {
  const findings: Finding[] = [];

  walk(context.source, (node) => {
    if (!ts.isCallExpression(node)) return;
    if (!isTestCall(node) && !isSuiteCall(node)) return;
    if (!modifiers(node.expression).includes('only')) return;

    findings.push(
      finding(
        context,
        node,
        'focused-test',
        'P1',
        `"${titleOf(node)}" uses .only: the rest of the suite doesn't run.`,
        'Remove .only before merging. In CI this silences the rest of the tests.',
      ),
    );
  });

  return findings;
};



/**
 * An async assertion with no `await` never gets checked.
 *
 * `expect(promise).rejects.toThrow()` returns a promise. Without `await` or
 * `return`, the test ends before it settles and the failure is lost — or
 * worse, it surfaces in a different test, blamed on the wrong case.
 *
 * It's the most common defect in async suites and the hardest to spot by
 * reading: the line looks complete. Jest sometimes warns and sometimes
 * doesn't, depending on the version and on whether another test absorbs
 * the rejection.
 */
export const missingAwait: Rule = (context) => {
  const findings: Finding[] = [];
  const playwright = usesPlaywright(context.source);

  walk(context.source, (node) => {
    if (!ts.isExpressionStatement(node)) return;

    const asyncExpect = findAsyncExpect(node.expression, playwright);
    if (asyncExpect === null) return;

    const subject = asyncExpect === 'poll' ? 'expect.poll(...)' : `expect(...).${asyncExpect}`;

    findings.push(
      finding(
        context,
        node,
        'missing-await',
        'P1',
        `${subject} with no await: the test ends before checking anything.`,
        'Add await, or return the expression.',
      ),
    );
  });

  return findings;
};

const ASYNC_MODIFIERS = new Set(['resolves', 'rejects']);

/**
 * Playwright matchers that wait for the element and return a promise.
 *
 * In Playwright EVERY assertion on a locator is asynchronous: it retries
 * until it passes or times out. Without `await`, the assertion gets
 * discarded and the test passes without having checked anything — the same
 * defect as with `.rejects`, but far more frequent because the line looks
 * complete.
 */
const PLAYWRIGHT_MATCHERS = new Set([
  'toBeVisible',
  'toBeHidden',
  'toBeEnabled',
  'toBeDisabled',
  'toBeChecked',
  'toBeEditable',
  'toBeEmpty',
  'toBeFocused',
  'toBeAttached',
  'toBeInViewport',
  'toContainText',
  'toHaveText',
  'toHaveValue',
  'toHaveValues',
  'toHaveAttribute',
  'toHaveClass',
  'toHaveCount',
  'toHaveCSS',
  'toHaveId',
  'toHaveJSProperty',
  'toHaveScreenshot',
  'toHaveTitle',
  'toHaveURL',
  'toBeOK',
  'toPass',
]);

/** Does the file import Playwright? Only then are its matchers asynchronous. */
function usesPlaywright(source: ts.SourceFile): boolean {
  return source.statements.some(
    (statement) =>
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteralLike(statement.moduleSpecifier) &&
      statement.moduleSpecifier.text.includes('@playwright/'),
  );
}

/**
 * Returns the async modifier (`resolves`, `rejects`, `poll`, or Playwright
 * async matcher) of an expression that starts at `expect(...)`, or null if it
 * isn't that shape.
 *
 * Only the bare expression is inspected: if the node were `await ...` or
 * `return ...`, it wouldn't be an ExpressionStatement with this shape.
 */
function findAsyncExpect(expression: ts.Expression, playwright: boolean): string | null {
  if (!ts.isCallExpression(expression)) return null;

  let current: ts.Node = expression;
  let modifier: string | null = null;
  let sawChainedCall = false;

  // Walked from the chain back to its root: expect(x).rejects.toThrow()
  while (ts.isCallExpression(current) || ts.isPropertyAccessExpression(current)) {
    if (ts.isPropertyAccessExpression(current)) {
      const name = current.name.text;
      if (ASYNC_MODIFIERS.has(name)) {
        modifier = name;
      } else if (
        name === 'poll' &&
        sawChainedCall &&
        ts.isIdentifier(current.expression) &&
        current.expression.text === 'expect'
      ) {
        // expect.poll(() => ...).toBe(...) returns a Promise in both Vitest and Playwright.
        modifier = 'poll';
      } else if (name === 'toPass' && modifier === null && hasCallbackExpectReceiver(current.expression)) {
        // expect(async () => { ... }).toPass() always returns a Promise even via custom fixtures.
        modifier = 'toPass';
      } else if (playwright && modifier === null && PLAYWRIGHT_MATCHERS.has(name)) {
        modifier = name;
      }
      current = current.expression;
    } else {
      if (current !== expression) {
        sawChainedCall = true;
      }
      current = current.expression;
    }
  }

  if (modifier === null) return null;
  return ts.isIdentifier(current) && current.text === 'expect' ? modifier : null;
}

function hasCallbackExpectReceiver(receiver: ts.Expression): boolean {
  let target: ts.Expression = receiver;
  if (ts.isPropertyAccessExpression(target) && target.name.text === 'not') {
    target = target.expression;
  }
  if (!ts.isCallExpression(target)) return false;
  const arg = target.arguments[0];
  return Boolean(arg && (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg)));
}

/**
 * An assertion inside a `catch` block never runs if the code doesn't throw.
 *
 * If `riskyOperation()` succeeds or fails silently, the `catch` block is
 * skipped entirely, and the test completes green without verifying anything.
 *
 * Safe alternatives:
 * - `await expect(promise).rejects.toThrow()`
 * - Put `expect.unreachable()`, `fail()`, or `throw` inside the `try` block
 * - Declare `expect.assertions(...)` / `expect.hasAssertions()`
 */
export const assertionInCatch: Rule = (context) => {
  const findings: Finding[] = [];

  walk(context.source, (node) => {
    if (!isTestCall(node)) return;
    const body = bodyOf(node);
    if (!body) return;

    if (hasAssertionPlanGuard(body)) return;

    walk(body, (inner) => {
      if (!ts.isTryStatement(inner)) return;
      if (!inner.catchClause) return;

      if (!containsAssertion(inner.catchClause.block, context.assertionHelpers)) return;
      if (hasFailureGuard(inner.tryBlock)) return;

      findings.push(
        finding(
          context,
          inner.catchClause,
          'assertion-in-catch',
          'P1',
          'Assertion inside a catch block without guaranteed failure in try block.',
          'If the code under test does not throw, the catch block is skipped and the test passes silently. Use await expect(promise).rejects.toThrow() instead, or add expect.unreachable() in the try block.',
        ),
      );
    });
  });

  return findings;
};

function hasFailureGuard(root: ts.Node): boolean {
  let found = false;

  function visit(node: ts.Node): void {
    if (found) return;
    if (
      node !== root &&
      (ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isArrowFunction(node))
    ) {
      return;
    }

    if (ts.isThrowStatement(node)) {
      found = true;
      return;
    }

    if (ts.isCallExpression(node)) {
      const expr = node.expression;
      if (ts.isIdentifier(expr) && expr.text === 'fail') {
        found = true;
        return;
      }
      if (ts.isPropertyAccessExpression(expr)) {
        const prop = expr.name.text;
        const target = expr.expression;
        if (ts.isIdentifier(target)) {
          if (target.text === 'expect' && (prop === 'unreachable' || prop === 'fail')) {
            found = true;
            return;
          }
          if (target.text === 'assert' && prop === 'fail') {
            found = true;
            return;
          }
        }
      }
    }

    node.forEachChild(visit);
  }

  visit(root);
  return found;
}

const PLAYWRIGHT_BOOLEAN_METHODS: Record<string, string> = {
  isVisible: 'toBeVisible',
  isHidden: 'toBeHidden',
  isEnabled: 'toBeEnabled',
  isDisabled: 'toBeDisabled',
  isChecked: 'toBeChecked',
  isEditable: 'toBeEditable',
};

interface ParsedBooleanAssertion {
  readonly expectCall: ts.CallExpression;
  readonly actual: ts.Expression;
  readonly matcher: string;
  readonly hasNot: boolean;
  readonly isPositive: boolean;
}

function parseBooleanAssertion(node: ts.CallExpression): ParsedBooleanAssertion | null {
  if (!ts.isPropertyAccessExpression(node.expression)) return null;

  const matcher = node.expression.name.text;
  let hasNot = false;
  let target: ts.Expression = node.expression.expression;

  if (ts.isPropertyAccessExpression(target) && target.name.text === 'not') {
    hasNot = true;
    target = target.expression;
  }

  if (!ts.isCallExpression(target)) return null;
  if (calleeName(target.expression) !== 'expect') return null;

  const expectCall = target;
  let actual = expectCall.arguments[0];
  if (!actual) return null;

  while (ts.isParenthesizedExpression(actual)) {
    actual = actual.expression;
  }

  let isPositive: boolean;
  if (matcher === 'toBe' || matcher === 'toEqual' || matcher === 'toStrictEqual') {
    if (node.arguments.length === 0) return null;
    const arg = node.arguments[0];
    if (!arg) return null;
    if (arg.kind === ts.SyntaxKind.TrueKeyword) {
      isPositive = true;
    } else if (arg.kind === ts.SyntaxKind.FalseKeyword) {
      isPositive = false;
    } else {
      return null;
    }
  } else if (matcher === 'toBeTruthy') {
    isPositive = true;
  } else if (matcher === 'toBeFalsy') {
    isPositive = false;
  } else {
    return null;
  }

  return { expectCall, actual, matcher, hasNot, isPositive };
}

interface AssertionSuggestion {
  readonly suggestedFix?: string;
  readonly customHint?: string;
}

function getBooleanAssertionSuggestion(
  expr: ts.Expression,
  targetBool: boolean,
  source: ts.SourceFile,
): AssertionSuggestion | null {
  let actual = expr;
  while (ts.isParenthesizedExpression(actual)) {
    actual = actual.expression;
  }

  if (ts.isBinaryExpression(actual)) {
    const op = actual.operatorToken.kind;
    let left = actual.left;
    let right = actual.right;

    while (ts.isParenthesizedExpression(left)) left = left.expression;
    while (ts.isParenthesizedExpression(right)) right = right.expression;

    const leftText = left.getText(source).trim();
    const rightText = right.getText(source).trim();

    if (op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsToken) {
      if (right.kind === ts.SyntaxKind.TrueKeyword) {
        return targetBool
          ? { suggestedFix: `expect(${leftText}).toBe(true)` }
          : { suggestedFix: `expect(${leftText}).not.toBe(true)` };
      }
      if (right.kind === ts.SyntaxKind.FalseKeyword) {
        return targetBool
          ? { suggestedFix: `expect(${leftText}).toBe(false)` }
          : { suggestedFix: `expect(${leftText}).not.toBe(false)` };
      }
      if (left.kind === ts.SyntaxKind.TrueKeyword) {
        return targetBool
          ? { suggestedFix: `expect(${rightText}).toBe(true)` }
          : { suggestedFix: `expect(${rightText}).not.toBe(true)` };
      }
      if (left.kind === ts.SyntaxKind.FalseKeyword) {
        return targetBool
          ? { suggestedFix: `expect(${rightText}).toBe(false)` }
          : { suggestedFix: `expect(${rightText}).not.toBe(false)` };
      }

      if (op === ts.SyntaxKind.EqualsEqualsEqualsToken) {
        return targetBool
          ? { suggestedFix: `expect(${leftText}).toBe(${rightText})` }
          : { suggestedFix: `expect(${leftText}).not.toBe(${rightText})` };
      } else {
        return targetBool
          ? { suggestedFix: `expect(${leftText}).toEqual(${rightText})` }
          : { suggestedFix: `expect(${leftText}).not.toEqual(${rightText})` };
      }
    }

    if (op === ts.SyntaxKind.ExclamationEqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsToken) {
      if (right.kind === ts.SyntaxKind.TrueKeyword) {
        return targetBool
          ? { suggestedFix: `expect(${leftText}).not.toBe(true)` }
          : { suggestedFix: `expect(${leftText}).toBe(true)` };
      }
      if (right.kind === ts.SyntaxKind.FalseKeyword) {
        return targetBool
          ? { suggestedFix: `expect(${leftText}).not.toBe(false)` }
          : { suggestedFix: `expect(${leftText}).toBe(false)` };
      }

      if (op === ts.SyntaxKind.ExclamationEqualsEqualsToken) {
        return targetBool
          ? { suggestedFix: `expect(${leftText}).not.toBe(${rightText})` }
          : { suggestedFix: `expect(${leftText}).toBe(${rightText})` };
      } else {
        return targetBool
          ? { suggestedFix: `expect(${leftText}).not.toEqual(${rightText})` }
          : { suggestedFix: `expect(${leftText}).toEqual(${rightText})` };
      }
    }

    if (op === ts.SyntaxKind.GreaterThanToken) {
      return targetBool
        ? { suggestedFix: `expect(${leftText}).toBeGreaterThan(${rightText})` }
        : { suggestedFix: `expect(${leftText}).toBeLessThanOrEqual(${rightText})` };
    }

    if (op === ts.SyntaxKind.GreaterThanEqualsToken) {
      return targetBool
        ? { suggestedFix: `expect(${leftText}).toBeGreaterThanOrEqual(${rightText})` }
        : { suggestedFix: `expect(${leftText}).toBeLessThan(${rightText})` };
    }

    if (op === ts.SyntaxKind.LessThanToken) {
      return targetBool
        ? { suggestedFix: `expect(${leftText}).toBeLessThan(${rightText})` }
        : { suggestedFix: `expect(${leftText}).toBeGreaterThanOrEqual(${rightText})` };
    }

    if (op === ts.SyntaxKind.LessThanEqualsToken) {
      return targetBool
        ? { suggestedFix: `expect(${leftText}).toBeLessThanOrEqual(${rightText})` }
        : { suggestedFix: `expect(${leftText}).toBeGreaterThan(${rightText})` };
    }

    if (op === ts.SyntaxKind.InstanceOfKeyword) {
      return targetBool
        ? { suggestedFix: `expect(${leftText}).toBeInstanceOf(${rightText})` }
        : { suggestedFix: `expect(${leftText}).not.toBeInstanceOf(${rightText})` };
    }

    if (op === ts.SyntaxKind.InKeyword) {
      return targetBool
        ? { suggestedFix: `expect(${rightText}).toHaveProperty(${leftText})` }
        : { suggestedFix: `expect(${rightText}).not.toHaveProperty(${leftText})` };
    }

    if (op === ts.SyntaxKind.AmpersandAmpersandToken) {
      return {
        customHint: `Split into separate assertions: expect(${leftText}).toBeTruthy() and expect(${rightText}).toBeTruthy() for clearer diagnostics.`,
      };
    }

    if (op === ts.SyntaxKind.BarBarToken) {
      return {
        customHint: `Avoid logical OR in assertions; assert on specific expected outcomes instead.`,
      };
    }

    return null;
  }

  if (ts.isCallExpression(actual)) {
    if (
      ts.isPropertyAccessExpression(actual.expression) &&
      actual.expression.name.text === 'includes' &&
      actual.arguments.length >= 1
    ) {
      const objText = actual.expression.expression.getText(source).trim();
      const argText = actual.arguments[0]!.getText(source).trim();
      return targetBool
        ? { suggestedFix: `expect(${objText}).toContain(${argText})` }
        : { suggestedFix: `expect(${objText}).not.toContain(${argText})` };
    }

    if (
      ts.isIdentifier(actual.expression) &&
      actual.expression.text === 'Boolean' &&
      actual.arguments.length === 1
    ) {
      const argText = actual.arguments[0]!.getText(source).trim();
      return targetBool
        ? { suggestedFix: `expect(${argText}).toBeTruthy()` }
        : { suggestedFix: `expect(${argText}).toBeFalsy()` };
    }

    if (ts.isPropertyAccessExpression(actual.expression)) {
      const methodName = actual.expression.name.text;
      const pwMatcher = PLAYWRIGHT_BOOLEAN_METHODS[methodName];
      if (pwMatcher) {
        const locText = actual.expression.expression.getText(source).trim();
        return targetBool
          ? { suggestedFix: `await expect(${locText}).${pwMatcher}()` }
          : { suggestedFix: `await expect(${locText}).not.${pwMatcher}()` };
      }
    }
  }

  if (ts.isAwaitExpression(actual) && ts.isCallExpression(actual.expression)) {
    const call = actual.expression;
    if (ts.isPropertyAccessExpression(call.expression)) {
      const methodName = call.expression.name.text;
      const pwMatcher = PLAYWRIGHT_BOOLEAN_METHODS[methodName];
      if (pwMatcher) {
        const locText = call.expression.expression.getText(source).trim();
        return targetBool
          ? { suggestedFix: `await expect(${locText}).${pwMatcher}()` }
          : { suggestedFix: `await expect(${locText}).not.${pwMatcher}()` };
      }
    }
  }

  if (
    ts.isPrefixUnaryExpression(actual) &&
    actual.operator === ts.SyntaxKind.ExclamationToken
  ) {
    let inner: ts.Expression = actual.operand;
    while (ts.isParenthesizedExpression(inner)) inner = inner.expression;

    const innerSuggestion = getBooleanAssertionSuggestion(inner, !targetBool, source);
    if (innerSuggestion) return innerSuggestion;

    const innerText = inner.getText(source).trim();
    return targetBool
      ? { suggestedFix: `expect(${innerText}).toBe(false)` }
      : { suggestedFix: `expect(${innerText}).toBe(true)` };
  }

  return null;
}

/**
 * Asserting boolean conditions with `.toBe(true)`, `.toBeTruthy()`, etc.,
 * conceals the actual values and prevents useful failure diffs.
 * E.g., `expect(a === b).toBe(true)` instead of `expect(a).toBe(b)`.
 */
export const redundantBooleanAssertion: Rule = (context) => {
  const findings: Finding[] = [];

  walk(context.source, (node) => {
    if (!ts.isCallExpression(node)) return;

    const parsed = parseBooleanAssertion(node);
    if (!parsed) return;

    const { actual, hasNot, isPositive } = parsed;
    const targetBool = hasNot ? !isPositive : isPositive;

    const suggestion = getBooleanAssertionSuggestion(actual, targetBool, context.source);
    if (!suggestion) return;

    const nodeText = node.getText(context.source).replace(/\s+/g, ' ').trim();
    const hint =
      suggestion.customHint ??
      `Use ${suggestion.suggestedFix} instead for clearer failure diffs and semantic assertions.`;

    findings.push(
      finding(
        context,
        node,
        'redundant-boolean-assertion',
        'P2',
        `Redundant boolean assertion: ${nodeText}.`,
        hint,
      ),
    );
  });

  return findings;
};

const TIMER_FUNCTIONS = new Set([
  'setTimeout',
  'setInterval',
  'setImmediate',
  'requestAnimationFrame',
]);

const GLOBAL_TIMER_HOSTS = new Set(['window', 'global', 'globalThis', 'self']);

const FAKE_TIMER_RUNNERS = new Set([
  'runAllTimers',
  'runAllTimersAsync',
  'advanceTimersByTime',
  'advanceTimersByTimeAsync',
  'runOnlyPendingTimers',
  'runOnlyPendingTimersAsync',
  'advanceTimersToNextTimer',
  'advanceTimersToNextTimerAsync',
  'runAllTicks',
]);

const CLOCK_TICK_METHODS = new Set(['tick', 'tickAsync', 'runAll', 'next']);

function timerCalleeLabel(expression: ts.Expression): string | null {
  if (ts.isIdentifier(expression) && TIMER_FUNCTIONS.has(expression.text)) {
    return expression.text;
  }

  if (ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression)) {
    const host = expression.expression.text;
    const method = expression.name.text;
    if (GLOBAL_TIMER_HOSTS.has(host) && TIMER_FUNCTIONS.has(method)) {
      return `${host}.${method}`;
    }
    if (host === 'process' && method === 'nextTick') {
      return 'process.nextTick';
    }
  }

  return null;
}

function testCallbackOf(
  call: ts.CallExpression,
): ts.ArrowFunction | ts.FunctionExpression | null {
  for (const argument of call.arguments) {
    if (ts.isArrowFunction(argument) || ts.isFunctionExpression(argument)) {
      return argument;
    }
  }
  return null;
}

function isDoneStyleCallback(fn: ts.ArrowFunction | ts.FunctionExpression): boolean {
  const isAsync = Boolean(fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword));
  if (isAsync) return false;
  const firstParam = fn.parameters[0];
  return Boolean(firstParam && ts.isIdentifier(firstParam.name));
}

function advancesFakeTimers(testBody: ts.Node): boolean {
  let found = false;

  walk(testBody, (node) => {
    if (found || !ts.isCallExpression(node)) return;
    if (!ts.isPropertyAccessExpression(node.expression)) return;

    const method = node.expression.name.text;
    const target = node.expression.expression;
    if (!ts.isIdentifier(target)) return;

    if ((target.text === 'jest' || target.text === 'vi') && FAKE_TIMER_RUNNERS.has(method)) {
      found = true;
      return;
    }

    if ((target.text === 'clock' || target.text === 'cy') && CLOCK_TICK_METHODS.has(method)) {
      found = true;
    }
  });

  return found;
}

function isInsidePromiseExecutor(node: ts.Node, boundary: ts.Node): boolean {
  let current: ts.Node | undefined = node.parent;
  while (current && current !== boundary) {
    if (
      ts.isNewExpression(current) &&
      ts.isIdentifier(current.expression) &&
      current.expression.text === 'Promise'
    ) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

function isAssertionCallNode(
  node: ts.CallExpression,
  assertionHelpers?: ReadonlySet<string>,
): boolean {
  const callee = node.expression;
  if (calleeName(callee) === 'expect') return true;
  if (ts.isPropertyAccessExpression(callee)) {
    if (ASSERTION_METHODS.has(callee.name.text)) return true;
    if (ts.isIdentifier(callee.expression) && callee.expression.text === 'assert') return true;
  }
  if (assertionHelpers && assertionHelpers.size > 0) {
    const dotted = dottedCalleePath(callee);
    if (dotted !== null && assertionHelpers.has(dotted)) return true;
  }
  return false;
}

function containsDirectTimerAssertion(
  callbackBody: ts.Node,
  assertionHelpers?: ReadonlySet<string>,
): boolean {
  let found = false;

  function visit(node: ts.Node): void {
    if (found) return;
    if (ts.isCallExpression(node)) {
      if (timerCalleeLabel(node.expression) !== null) return;
      if (isAssertionCallNode(node, assertionHelpers)) {
        found = true;
        return;
      }
    }
    node.forEachChild(visit);
  }

  visit(callbackBody);
  return found;
}

/**
 * Assertions placed inside unawaited timer callbacks (`setTimeout`,
 * `setInterval`, `setImmediate`, `requestAnimationFrame`, `process.nextTick`)
 * execute after the test body has already returned green unless fake timers
 * are advanced, a `done` callback is used, or the timer is wrapped in an
 * awaited `Promise`.
 */
export const floatingTimerAssertion: Rule = (context) => {
  const findings: Finding[] = [];

  walk(context.source, (node) => {
    if (!isTestCall(node)) return;
    const testFn = testCallbackOf(node);
    if (!testFn) return;

    if (isDoneStyleCallback(testFn)) return;
    if (advancesFakeTimers(testFn.body)) return;

    walk(testFn.body, (inner) => {
      if (!ts.isCallExpression(inner)) return;
      const timerName = timerCalleeLabel(inner.expression);
      if (timerName === null) return;

      const callbackArg = inner.arguments[0];
      if (!callbackArg) return;
      if (!ts.isArrowFunction(callbackArg) && !ts.isFunctionExpression(callbackArg)) return;

      if (isInsidePromiseExecutor(inner, testFn.body)) return;
      if (!containsDirectTimerAssertion(callbackArg.body, context.assertionHelpers)) return;

      findings.push(
        finding(
          context,
          inner,
          'floating-timer-assertion',
          'P1',
          `Assertion inside ${timerName}() callback runs after the test finishes and will not fail the test reliably.`,
          'Advance fake timers (e.g. jest.advanceTimersByTime(...) / vi.advanceTimersByTime(...)), wrap the timer in an awaited Promise, or use await expect.poll(...).',
        ),
      );
    });
  });

  return findings;
};

type VacuousCheckKind = 'truthy' | 'defined';

type VacuousSubjectKind =
  | 'object-literal'
  | 'array-literal'
  | 'function-expression'
  | 'typeof-expression'
  | 'template-literal'
  | 'constant-literal';

interface ParsedVacuousAssertion {
  readonly actual: ts.Expression;
  readonly checkKind: VacuousCheckKind;
  readonly matcherLabel: string;
  readonly isChaiAssert: boolean;
}

const CHAI_VACUOUS_MATCHERS: Record<string, VacuousCheckKind> = {
  isOk: 'truthy',
  isDefined: 'defined',
  isNotNull: 'defined',
  exists: 'defined',
};

function parseVacuousAssertion(node: ts.CallExpression): ParsedVacuousAssertion | null {
  if (!ts.isPropertyAccessExpression(node.expression)) return null;

  // Chai: assert.isOk(x), assert.isDefined(x), assert.isNotNull(x), assert.exists(x)
  if (
    ts.isIdentifier(node.expression.expression) &&
    node.expression.expression.text === 'assert'
  ) {
    const chaiMethod = node.expression.name.text;
    const checkKind = CHAI_VACUOUS_MATCHERS[chaiMethod];
    const actualArg = node.arguments[0];
    if (checkKind && actualArg) {
      let actual = actualArg;
      while (ts.isParenthesizedExpression(actual)) actual = actual.expression;
      return {
        actual,
        checkKind,
        matcherLabel: `assert.${chaiMethod}(...)`,
        isChaiAssert: true,
      };
    }
    return null;
  }

  // Jest / Vitest: expect(x).toBeTruthy(), .toBeDefined(), .not.toBeNull(), .not.toBeUndefined(), .not.toBeFalsy()
  const matcher = node.expression.name.text;
  if (node.arguments.length > 0) return null;

  let hasNot = false;
  let receiver: ts.Expression = node.expression.expression;
  if (ts.isPropertyAccessExpression(receiver) && receiver.name.text === 'not') {
    hasNot = true;
    receiver = receiver.expression;
  }

  if (!ts.isCallExpression(receiver) || calleeName(receiver.expression) !== 'expect') {
    return null;
  }

  const rawActual = receiver.arguments[0];
  if (!rawActual) return null;

  let actual = rawActual;
  while (ts.isParenthesizedExpression(actual)) {
    actual = actual.expression;
  }

  if (!hasNot && matcher === 'toBeTruthy') {
    return { actual, checkKind: 'truthy', matcherLabel: '.toBeTruthy()', isChaiAssert: false };
  }
  if (!hasNot && matcher === 'toBeDefined') {
    return { actual, checkKind: 'defined', matcherLabel: '.toBeDefined()', isChaiAssert: false };
  }
  if (hasNot && matcher === 'toBeFalsy') {
    return { actual, checkKind: 'truthy', matcherLabel: '.not.toBeFalsy()', isChaiAssert: false };
  }
  if (hasNot && (matcher === 'toBeNull' || matcher === 'toBeUndefined')) {
    return {
      actual,
      checkKind: 'defined',
      matcherLabel: `.not.${matcher}()`,
      isChaiAssert: false,
    };
  }

  return null;
}

function classifyVacuousSubject(
  actual: ts.Expression,
  checkKind: VacuousCheckKind,
): VacuousSubjectKind | null {
  if (ts.isObjectLiteralExpression(actual)) return 'object-literal';
  if (ts.isArrayLiteralExpression(actual)) return 'array-literal';
  if (ts.isArrowFunction(actual) || ts.isFunctionExpression(actual)) return 'function-expression';
  if (ts.isTypeOfExpression(actual)) return 'typeof-expression';

  if (ts.isTemplateExpression(actual)) {
    if (checkKind === 'defined') return 'template-literal';
    const hasStaticText =
      actual.head.text.length > 0 ||
      actual.templateSpans.some((span) => span.literal.text.length > 0);
    return hasStaticText ? 'template-literal' : null;
  }

  if (ts.isRegularExpressionLiteral(actual) || actual.kind === ts.SyntaxKind.TrueKeyword) {
    return 'constant-literal';
  }

  if (actual.kind === ts.SyntaxKind.FalseKeyword) {
    return checkKind === 'defined' ? 'constant-literal' : null;
  }

  if (ts.isNumericLiteral(actual)) {
    if (checkKind === 'defined') return 'constant-literal';
    return Number(actual.text) !== 0 ? 'constant-literal' : null;
  }

  if (ts.isStringLiteralLike(actual)) {
    if (checkKind === 'defined') return 'constant-literal';
    return actual.text.length > 0 ? 'constant-literal' : null;
  }

  return null;
}

/**
 * Assertions checking truthiness or existence (`.toBeTruthy()`, `.toBeDefined()`,
 * `.not.toBeNull()`, `.not.toBeUndefined()`) on expressions that JavaScript
 * guarantees to be non-null and truthy by construction — such as object/array
 * literals, uninvoked arrow functions, `typeof` expressions, or non-empty
 * template/primitive literals — can never fail.
 */
export const vacuousAssertion: Rule = (context) => {
  const findings: Finding[] = [];

  walk(context.source, (node) => {
    if (!ts.isCallExpression(node)) return;

    const parsed = parseVacuousAssertion(node);
    if (!parsed) return;

    const subjectKind = classifyVacuousSubject(parsed.actual, parsed.checkKind);
    if (!subjectKind) return;

    const exprText = node.getText(context.source).replace(/\s+/g, ' ').trim();

    findings.push(
      finding(
        context,
        node,
        'vacuous-assertion',
        'P1',
        `Vacuous assertion: ${exprText} always passes regardless of runtime state.`,
        'Assert directly on the variable or call result under test instead of a guaranteed-truthy expression.',
      ),
    );
  });

  return findings;
};

function staticTitleOf(call: ts.CallExpression): string | null {
  const first = call.arguments[0];
  if (!first || !ts.isStringLiteralLike(first)) return null;
  return first.text;
}

function isCurriedCallPrefix(node: ts.CallExpression): boolean {
  return Boolean(node.parent && ts.isCallExpression(node.parent) && node.parent.expression === node);
}

/**
 * Duplicate `it`/`test` or `describe` titles within the same lexical suite
 * scope conceal copy-paste errors, make CI failure logs ambiguous, and collide
 * on title-indexed snapshots or `--testNamePattern` filters.
 */
export const duplicateTestTitle: Rule = (context) => {
  const findings: Finding[] = [];

  function inspectScope(
    root: ts.Node,
    seenTests: Map<string, number>,
    seenSuites: Map<string, number>,
  ): void {
    function visit(node: ts.Node): void {
      if (node !== root) {
        if (ts.isIfStatement(node)) {
          inspectScope(node.thenStatement, new Map(seenTests), new Map(seenSuites));
          if (node.elseStatement) {
            inspectScope(node.elseStatement, new Map(seenTests), new Map(seenSuites));
          }
          return;
        }

        if (ts.isSwitchStatement(node)) {
          for (const clause of node.caseBlock.clauses) {
            inspectScope(clause, new Map(seenTests), new Map(seenSuites));
          }
          return;
        }

        if (isSuiteCall(node) && !isCurriedCallPrefix(node)) {
          const title = staticTitleOf(node);
          if (title !== null) {
            const { line } = locate(context.source, node);
            const firstLine = seenSuites.get(title);
            if (firstLine !== undefined) {
              findings.push(
                finding(
                  context,
                  node,
                  'duplicate-test-title',
                  'P2',
                  `Duplicate suite title "${title}" in the same parent scope (first defined on line ${firstLine}).`,
                  'Give each test or describe block a distinct title describing its specific scenario so failures and snapshots remain unambiguous.',
                ),
              );
            } else {
              seenSuites.set(title, line);
            }
          }

          const suiteBody = bodyOf(node);
          if (suiteBody) {
            inspectScope(suiteBody, new Map(), new Map());
          }
          return;
        }

        if (isTestCall(node) && !isCurriedCallPrefix(node)) {
          const title = staticTitleOf(node);
          if (title !== null) {
            const { line } = locate(context.source, node);
            const firstLine = seenTests.get(title);
            if (firstLine !== undefined) {
              findings.push(
                finding(
                  context,
                  node,
                  'duplicate-test-title',
                  'P2',
                  `Duplicate test title "${title}" in the same suite scope (first defined on line ${firstLine}).`,
                  'Give each test or describe block a distinct title describing its specific scenario so failures and snapshots remain unambiguous.',
                ),
              );
            } else {
              seenTests.set(title, line);
            }
          }
          return;
        }
      }

      node.forEachChild(visit);
    }

    visit(root);
  }

  inspectScope(context.source, new Map(), new Map());
  return findings;
};

function isSpyOrMockCreation(expr: ts.Expression): { isCreation: boolean; kind: string } {
  if (!ts.isCallExpression(expr)) return { isCreation: false, kind: '' };

  const callee = expr.expression;
  if (ts.isPropertyAccessExpression(callee)) {
    const obj = callee.expression;
    const prop = callee.name.text;
    if (ts.isIdentifier(obj)) {
      const objName = obj.text;
      if ((objName === 'jest' || objName === 'vi') && (prop === 'spyOn' || prop === 'fn')) {
        return { isCreation: true, kind: `${objName}.${prop}` };
      }
      if (objName === 'sinon' && (prop === 'spy' || prop === 'stub')) {
        return { isCreation: true, kind: `sinon.${prop}` };
      }
    }
  }

  return { isCreation: false, kind: '' };
}

function isIdentifierAsserted(
  identifierName: string,
  body: ts.Node,
  assertionHelpers?: ReadonlySet<string>,
): boolean {
  let asserted = false;

  walk(body, (node) => {
    if (asserted || !ts.isCallExpression(node)) return;

    if (isAssertionCallNode(node, assertionHelpers)) {
      walk(node, (inner) => {
        if (ts.isIdentifier(inner) && inner.text === identifierName) {
          asserted = true;
        }
      });
    }
  });

  return asserted;
}

/**
 * Flags test spies or mock functions created inside a test that are never verified
 * with an assertion.
 */
export const mockWithoutAssertion: Rule = (context) => {
  const findings: Finding[] = [];

  walk(context.source, (node) => {
    if (!isTestCall(node)) return;
    const body = bodyOf(node);
    if (!body) return;

    walk(body, (inner) => {
      if (!ts.isVariableDeclaration(inner) || !inner.initializer) return;
      if (!ts.isIdentifier(inner.name)) return;

      const varName = inner.name.text;
      const { isCreation, kind } = isSpyOrMockCreation(inner.initializer);
      if (!isCreation) return;

      const isObservingSpy = kind.includes('spyOn') || /(?:spy|mock)/i.test(varName);
      if (!isObservingSpy) return;

      if (!isIdentifierAsserted(varName, body, context.assertionHelpers)) {
        findings.push(
          finding(
            context,
            inner,
            'mock-without-assertion',
            'P2',
            `Spy/mock "${varName}" was created with ${kind} but is never asserted with expect().`,
            `Add an assertion verifying calls (e.g. "expect(${varName}).toHaveBeenCalled()") or remove the unasserted spy.`,
          ),
        );
      }
    });
  });

  return findings;
};

const UNINVOKED_MATCHERS = new Set([
  'toBe',
  'toEqual',
  'toStrictEqual',
  'toBeTruthy',
  'toBeFalsy',
  'toBeDefined',
  'toBeUndefined',
  'toBeNull',
  'toBeNaN',
  'toBeInstanceOf',
  'toBeGreaterThan',
  'toBeGreaterThanOrEqual',
  'toBeLessThan',
  'toBeLessThanOrEqual',
  'toBeCloseTo',
  'toContain',
  'toContainEqual',
  'toHaveLength',
  'toHaveProperty',
  'toMatch',
  'toMatchObject',
  'toMatchSnapshot',
  'toMatchInlineSnapshot',
  'toThrow',
  'toThrowError',
  'toReturn',
  'toHaveReturned',
  'toReturnTimes',
  'toHaveReturnedTimes',
  'toReturnWith',
  'toHaveReturnedWith',
  'toHaveBeenLastCalledWith',
  'toHaveBeenNthCalledWith',
  'toHaveBeenCalled',
  'toBeCalled',
  'toHaveBeenCalledTimes',
  'toBeCalledTimes',
  'toHaveBeenCalledWith',
  'toBeCalledWith',
  'lastCalledWith',
  'nthCalledWith',
  'toBeVisible',
  'toBeHidden',
  'toBeEnabled',
  'toBeDisabled',
  'toBeChecked',
  'toBeEditable',
  'toBeEmpty',
  'toBeFocused',
  'toBeAttached',
  'toBeInViewport',
  'toContainText',
  'toHaveText',
  'toHaveValue',
  'toHaveValues',
  'toHaveAttribute',
  'toHaveClass',
  'toHaveCount',
  'toHaveCSS',
  'toHaveId',
  'toHaveJSProperty',
  'toHaveScreenshot',
  'toHaveTitle',
  'toHaveURL',
  'toBeOK',
  'toPass',
]);

function unwindsToExpect(expr: ts.Expression): boolean {
  let current: ts.Expression = expr;
  while (ts.isPropertyAccessExpression(current)) {
    const name = current.name.text;
    if (name !== 'not' && name !== 'resolves' && name !== 'rejects') {
      return false;
    }
    current = current.expression;
  }
  if (ts.isCallExpression(current)) {
    return calleeName(current.expression) === 'expect';
  }
  return false;
}

/**
 * Flags matchers or modifiers referenced as a property without being invoked
 * as a function call, e.g. `expect(x).toBeDefined;` or `expect(x).not.toBeNull;`.
 *
 * In Jest and Vitest, property access without parentheses is a no-op that silently passes.
 */
export const uninvokedMatcher: Rule = (context) => {
  const findings: Finding[] = [];

  walk(context.source, (node) => {
    if (!ts.isPropertyAccessExpression(node)) return;

    // If it's invoked as a function call (e.g. expect(x).toBeDefined()), it is valid.
    if (node.parent && ts.isCallExpression(node.parent) && node.parent.expression === node) {
      return;
    }

    // If this is an intermediate property access in a chain (e.g. `expect(x).not` in `expect(x).not.toBe(...)`),
    // skip: only evaluate the terminal access.
    if (node.parent && ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node) {
      return;
    }

    const propName = node.name.text;
    const isMatcher = UNINVOKED_MATCHERS.has(propName);
    const isModifier = propName === 'not' || propName === 'resolves' || propName === 'rejects';

    if (!isMatcher && !isModifier) return;
    if (!unwindsToExpect(node.expression)) return;

    const message = isMatcher
      ? `Matcher ".${propName}" was referenced as a property without being invoked.`
      : `Matcher modifier ".${propName}" was referenced without a chained matcher.`;

    const hint = isMatcher
      ? `Invoke the matcher with parentheses: expect(...).${propName}().`
      : `Chain a valid matcher after .${propName}, e.g. .${propName}.toBe(...).`;

    findings.push(finding(context, node, 'uninvoked-matcher', 'P1', message, hint));
  });

  return findings;
};

function isOuterAssertionCallNode(
  node: ts.CallExpression,
  assertionHelpers?: ReadonlySet<string>,
): boolean {
  if (!isAssertionCallNode(node, assertionHelpers)) return false;
  // If the parent is a PropertyAccessExpression whose expression is this call (e.g. expect(a).toBe),
  // this call is an intermediate call, not the outer assertion call.
  if (node.parent && ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node) {
    return false;
  }
  return true;
}

function hasAssertionPlanGuard(body: ts.Node): boolean {
  let guarded = false;
  walk(body, (n) => {
    if (guarded || !ts.isCallExpression(n)) return;
    if (ts.isPropertyAccessExpression(n.expression)) {
      const obj = n.expression.expression;
      const method = n.expression.name.text;
      if (ts.isIdentifier(obj) && obj.text === 'expect') {
        if (method === 'assertions' || method === 'hasAssertions') {
          guarded = true;
        }
      }
    }
  });
  return guarded;
}

function getEnclosingConditionalKind(node: ts.Node, rootBody: ts.Node): string | null {
  let curr: ts.Node = node;
  while (curr.parent && curr.parent !== rootBody) {
    const parent: ts.Node = curr.parent;
    if (ts.isIfStatement(parent)) {
      if (parent.thenStatement === curr || parent.elseStatement === curr) {
        return 'an if statement';
      }
    } else if (ts.isForStatement(parent) || ts.isForInStatement(parent) || ts.isForOfStatement(parent)) {
      if (parent.statement === curr) {
        return 'a loop';
      }
    } else if (ts.isWhileStatement(parent) || ts.isDoStatement(parent)) {
      if (parent.statement === curr) {
        return 'a loop';
      }
    } else if (ts.isSwitchStatement(parent)) {
      if (parent.caseBlock === curr) {
        return 'a switch statement';
      }
    } else if (ts.isConditionalExpression(parent)) {
      if (parent.whenTrue === curr || parent.whenFalse === curr) {
        return 'a conditional expression';
      }
    }
    curr = parent;
  }
  return null;
}

/**
 * Flags assertions placed inside conditional statements (if, switch, loops, ternary)
 * without an explicit assertion plan guard (such as `expect.hasAssertions()`).
 *
 * If the condition evaluates to false or the collection is empty, the assertion
 * never runs and the test passes green with false confidence.
 */
export const conditionalAssertion: Rule = (context) => {
  const findings: Finding[] = [];

  walk(context.source, (node) => {
    if (!isTestCall(node)) return;
    const body = bodyOf(node);
    if (!body) return;

    if (hasAssertionPlanGuard(body)) return;

    walk(body, (inner) => {
      if (!ts.isCallExpression(inner)) return;
      if (!isOuterAssertionCallNode(inner, context.assertionHelpers)) return;

      const condKind = getEnclosingConditionalKind(inner, body);
      if (!condKind) return;

      findings.push(
        finding(
          context,
          inner,
          'conditional-assertion',
          'P2',
          `Assertion is inside ${condKind} without an assertion plan (e.g. expect.hasAssertions()).`,
          'Move the assertion outside the conditional, test each branch in a separate test, or declare expect.hasAssertions().',
        ),
      );
    });
  });

  return findings;
};

/**
 * Flags .toBe() or Chai .equal() assertions called on object or array literals.
 *
 * In JavaScript, fresh object/array literals ({}, []) are allocated with unique
 * memory references. Thus:
 * - `expect(val).toBe({})` or `expect(val).toBe([])` will ALWAYS fail (impossible equality).
 * - `expect(val).not.toBe({})` or `expect(val).not.toBe([])` is a tautology that ALWAYS passes.
 *
 * Tests should use `.toEqual()` or `.toStrictEqual()` for value equality.
 */
export const referenceEqualityOnLiteral: Rule = (context) => {
  const findings: Finding[] = [];

  walk(context.source, (node) => {
    if (!ts.isCallExpression(node)) return;
    if (node.arguments.length === 0) return;

    const arg = node.arguments[0];
    if (!arg || (!ts.isObjectLiteralExpression(arg) && !ts.isArrayLiteralExpression(arg))) {
      return;
    }

    const callee = node.expression;
    if (!ts.isPropertyAccessExpression(callee)) return;

    const methodName = callee.name.text;
    const isReferenceCheck = methodName === 'toBe' || methodName === 'equal';
    if (!isReferenceCheck) return;

    // Verify it unwinds to expect(...)
    let current: ts.Expression = callee.expression;
    let hasNot = false;
    let validExpectChain = false;

    while (ts.isPropertyAccessExpression(current)) {
      const name = current.name.text;
      if (name === 'not') {
        hasNot = true;
      } else if (name === 'to') {
        // Chai support: expect(x).to.equal({...})
      } else if (name !== 'resolves' && name !== 'rejects') {
        break;
      }
      current = current.expression;
    }

    if (ts.isCallExpression(current) && calleeName(current.expression) === 'expect') {
      validExpectChain = true;
    }

    if (!validExpectChain) return;

    const kindDesc = ts.isObjectLiteralExpression(arg) ? 'an object literal' : 'an array literal';

    if (hasNot) {
      findings.push(
        finding(
          context,
          node,
          'reference-equality-on-literal',
          'P1',
          `Tautological reference check: .not.${methodName}() called with ${kindDesc} always passes because fresh literals never share references.`,
          `Use .not.toEqual() or .not.toStrictEqual() for deep structural comparison.`,
        ),
      );
    } else {
      findings.push(
        finding(
          context,
          node,
          'reference-equality-on-literal',
          'P1',
          `Impossible reference check: .${methodName}() called with ${kindDesc} checks memory identity instead of deep equality.`,
          `Use .toEqual() or .toStrictEqual() instead of .${methodName}() for structural object or array comparison.`,
        ),
      );
    }
  });

  return findings;
};

/**
 * Flags promise chains with assertions (.then() or .catch()) in synchronous tests
 * that are not returned or awaited.
 *
 * In a non-async test without a `done` callback, when a promise chain is unreturned,
 * the test runner finishes synchronously and marks the test as PASSING before the
 * promise resolves. Any assertion failures inside the promise are unhandled or missed.
 */
export const unreturnedPromiseAssertion: Rule = (context) => {
  const findings: Finding[] = [];

  walk(context.source, (node) => {
    if (!isTestCall(node)) return;

    // Find the test function argument
    let callback: ts.ArrowFunction | ts.FunctionExpression | null = null;
    for (const arg of node.arguments) {
      if (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg)) {
        callback = arg;
        break;
      }
    }

    if (!callback) return;

    // If marked async, promises are handled in an async context
    const isAsync = callback.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword);
    if (isAsync) return;

    // If it has a done callback parameter (e.g. it('...', (done) => ...)), runner waits for done()
    if (callback.parameters.length > 0) return;

    // If the body is an expression body (e.g. () => promise.then(...)), it is implicitly returned
    if (!ts.isBlock(callback.body)) return;

    const blockBody = callback.body;

    walk(blockBody, (inner) => {
      if (!ts.isCallExpression(inner)) return;

      // Must be a call to .then(...) or .catch(...)
      if (!ts.isPropertyAccessExpression(inner.expression)) return;
      const propName = inner.expression.name.text;
      if (propName !== 'then' && propName !== 'catch') return;

      // Must contain an assertion inside this .then/.catch call
      if (!containsAssertion(inner, context.assertionHelpers)) return;

      // Check if this promise call (or an outer chain wrapping it) is returned
      let curr: ts.Node = inner;
      let isReturned = false;

      while (curr.parent && curr.parent !== blockBody) {
        if (ts.isReturnStatement(curr.parent)) {
          isReturned = true;
          break;
        }
        curr = curr.parent;
      }

      if (curr.parent && ts.isReturnStatement(curr.parent)) {
        isReturned = true;
      }

      if (!isReturned) {
        // Avoid double-reporting if an outer .catch() wraps an inner .then()
        if (
          inner.parent &&
          ts.isPropertyAccessExpression(inner.parent) &&
          (inner.parent.name.text === 'then' || inner.parent.name.text === 'catch')
        ) {
          return;
        }

        findings.push(
          finding(
            context,
            inner,
            'unreturned-promise-assertion',
            'P1',
            `Promise chain with assertions in synchronous test "${titleOf(node)}" is not returned. The test will finish before assertions run.`,
            'Make the test function async and await the promise, or return the promise from the test.',
          ),
        );
      }
    });
  });

  return findings;
};

function isAssertionPlanCall(node: ts.CallExpression): boolean {
  if (!ts.isPropertyAccessExpression(node.expression)) return false;
  const target = node.expression.expression;
  const method = node.expression.name.text;
  return (
    ts.isIdentifier(target) &&
    target.text === 'expect' &&
    (method === 'assertions' || method === 'hasAssertions')
  );
}

function hasDirectThrow(root: ts.Node): boolean {
  let found = false;

  function visit(current: ts.Node): void {
    if (found) return;
    if (ts.isThrowStatement(current)) {
      found = true;
      return;
    }
    if (
      current !== root &&
      (ts.isFunctionDeclaration(current) ||
        ts.isFunctionExpression(current) ||
        ts.isArrowFunction(current))
    ) {
      return;
    }
    current.forEachChild(visit);
  }

  visit(root);
  return found;
}

function containsTryScopedAssertion(
  tryBlock: ts.Block,
  assertionHelpers?: ReadonlySet<string>,
): boolean {
  let found = false;

  function visit(current: ts.Node): void {
    if (found) return;
    if (ts.isFunctionDeclaration(current) || ts.isClassDeclaration(current)) {
      return;
    }
    if (current !== tryBlock && ts.isTryStatement(current) && current.catchClause) {
      if (!hasDirectThrow(current.catchClause.block)) {
        visit(current.catchClause.block);
        if (current.finallyBlock) visit(current.finallyBlock);
        return;
      }
    }
    if (
      ts.isCallExpression(current) &&
      isAssertionCallNode(current, assertionHelpers) &&
      !isAssertionPlanCall(current)
    ) {
      found = true;
      return;
    }
    current.forEachChild(visit);
  }

  visit(tryBlock);
  return found;
}

function isPromiseRejectCall(expr: ts.Expression): boolean {
  let target = expr;
  while (ts.isParenthesizedExpression(target)) {
    target = target.expression;
  }
  return (
    ts.isCallExpression(target) &&
    ts.isPropertyAccessExpression(target.expression) &&
    ts.isIdentifier(target.expression.expression) &&
    target.expression.expression.text === 'Promise' &&
    target.expression.name.text === 'reject'
  );
}

function returnsPromiseRejection(root: ts.Node): boolean {
  if (ts.isExpression(root) && isPromiseRejectCall(root)) {
    return true;
  }
  let found = false;
  walk(root, (current) => {
    if (found) return;
    if (ts.isReturnStatement(current) && current.expression && isPromiseRejectCall(current.expression)) {
      found = true;
    }
  });
  return found;
}

function callsDoneWithError(root: ts.Node, doneParamName: string | null): boolean {
  if (!doneParamName) return false;
  let found = false;
  walk(root, (current) => {
    if (found || !ts.isCallExpression(current)) return;
    const expr = current.expression;
    if (ts.isIdentifier(expr) && expr.text === doneParamName && current.arguments.length > 0) {
      found = true;
      return;
    }
    if (
      ts.isPropertyAccessExpression(expr) &&
      ts.isIdentifier(expr.expression) &&
      expr.expression.text === doneParamName &&
      expr.name.text === 'fail'
    ) {
      found = true;
    }
  });
  return found;
}

function catchHandlesFailure(
  root: ts.Node,
  doneParamName: string | null,
  assertionHelpers?: ReadonlySet<string>,
): boolean {
  return (
    hasFailureGuard(root) ||
    containsAssertion(root, assertionHelpers) ||
    callsDoneWithError(root, doneParamName) ||
    returnsPromiseRejection(root)
  );
}

function isThenChainWithAssertion(
  expr: ts.Expression,
  assertionHelpers?: ReadonlySet<string>,
): boolean {
  return (
    ts.isCallExpression(expr) &&
    ts.isPropertyAccessExpression(expr.expression) &&
    expr.expression.name.text === 'then' &&
    containsAssertion(expr, assertionHelpers)
  );
}

/**
 * Flags `try/catch` blocks and chained `.catch()` handlers that silently swallow
 * `AssertionError`s thrown by assertions inside the `try` block or promise chain.
 *
 * When `expect(...)` fails inside a `try` block whose `catch` neither rethrows,
 * invokes a failure guard (`fail()`, `expect.unreachable()`, `assert.fail()`,
 * `done(err)`), nor asserts on the error, the test passes green despite a broken
 * expectation.
 */
export const swallowedAssertionError: Rule = (context) => {
  const findings: Finding[] = [];
  const playwright = usesPlaywright(context.source);

  walk(context.source, (node) => {
    if (!isTestCall(node)) return;
    const testFn = testCallbackOf(node);
    if (!testFn) return;

    const firstParam = testFn.parameters[0];
    const doneParamName =
      isDoneStyleCallback(testFn) && firstParam && ts.isIdentifier(firstParam.name)
        ? firstParam.name.text
        : null;

    walk(testFn.body, (inner) => {
      if (ts.isTryStatement(inner) && inner.catchClause) {
        if (!containsTryScopedAssertion(inner.tryBlock, context.assertionHelpers)) return;
        if (catchHandlesFailure(inner.catchClause.block, doneParamName, context.assertionHelpers)) return;

        findings.push(
          finding(
            context,
            inner.catchClause,
            'swallowed-assertion-error',
            'P1',
            'Catch block silently swallows AssertionError thrown by assertions in the try block.',
            'Move assertions outside the try/catch block, rethrow the error in catch, or use await expect(promise).rejects.toThrow().',
          ),
        );
        return;
      }

      if (
        ts.isCallExpression(inner) &&
        ts.isPropertyAccessExpression(inner.expression) &&
        inner.expression.name.text === 'catch'
      ) {
        const receiver = inner.expression.expression;
        const isSwallowedAsyncAssertion =
          findAsyncExpect(receiver, playwright) !== null ||
          isThenChainWithAssertion(receiver, context.assertionHelpers);
        if (!isSwallowedAsyncAssertion) return;

        const handler = inner.arguments[0];
        if (!handler || (!ts.isArrowFunction(handler) && !ts.isFunctionExpression(handler))) {
          return;
        }
        if (catchHandlesFailure(handler.body, doneParamName, context.assertionHelpers)) return;

        findings.push(
          finding(
            context,
            inner,
            'swallowed-assertion-error',
            'P1',
            'Chained .catch() silently swallows rejections from an async assertion.',
            'Remove .catch() from the assertion chain, or rethrow the error so assertion failures still fail the test.',
          ),
        );
      }
    });
  });

  return findings;
};

const ALWAYS_SYNC_ITERATORS = new Set([
  'forEach',
  'filter',
  'some',
  'every',
  'find',
  'findIndex',
  'findLast',
  'findLastIndex',
]);

const PROMISE_ARRAY_ITERATORS = new Set(['map', 'flatMap']);

function isAsyncCallback(node: ts.Expression): node is ts.ArrowFunction | ts.FunctionExpression {
  if (!ts.isArrowFunction(node) && !ts.isFunctionExpression(node)) return false;
  return Boolean(node.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword));
}

function isDiscardedOrDirectlyAwaited(call: ts.CallExpression): boolean {
  let curr: ts.Node = call;
  while (curr.parent && ts.isParenthesizedExpression(curr.parent)) {
    curr = curr.parent;
  }
  const parent = curr.parent;
  if (!parent) return false;
  return (
    ts.isExpressionStatement(parent) ||
    ts.isAwaitExpression(parent) ||
    ts.isVoidExpression(parent)
  );
}

/**
 * Flags `async` callbacks containing assertions passed to synchronous array/collection
 * iterator methods (`.forEach()`, `.filter()`, `.some()`, `.every()`, `.find()`,
 * `.findIndex()`, `.findLast()`, `.findLastIndex()`), as well as `.map()`/`.flatMap()`
 * calls whose resulting array of promises is discarded or directly awaited without
 * `Promise.all()`.
 *
 * Synchronous iterators never await returned promises, so the test completes green
 * before the assertions inside the async callback settle.
 */
export const asyncCallbackInSyncIterator: Rule = (context) => {
  const findings: Finding[] = [];

  walk(context.source, (node) => {
    if (!isTestCall(node)) return;
    const body = bodyOf(node);
    if (!body) return;

    walk(body, (inner) => {
      if (!ts.isCallExpression(inner)) return;
      if (!ts.isPropertyAccessExpression(inner.expression)) return;

      const method = inner.expression.name.text;
      const isAlwaysSync = ALWAYS_SYNC_ITERATORS.has(method);
      const isPromiseArray = PROMISE_ARRAY_ITERATORS.has(method);
      if (!isAlwaysSync && !isPromiseArray) return;

      const callback = inner.arguments[0];
      if (!callback || !isAsyncCallback(callback)) return;
      if (!containsAssertion(callback.body, context.assertionHelpers)) return;

      if (isPromiseArray && !isDiscardedOrDirectlyAwaited(inner)) {
        return;
      }

      const message = isAlwaysSync
        ? `Async callback with assertions inside .${method}() is not awaited: the test finishes before assertions execute.`
        : `Async callback with assertions inside .${method}() produces unawaited promises that are not collected with Promise.all().`;

      findings.push(
        finding(
          context,
          inner,
          'async-callback-in-sync-iterator',
          'P1',
          message,
          'Use a for...of loop with await, or await Promise.all(items.map(async (...) => { ... })) so every async assertion completes before the test ends.',
        ),
      );
    });
  });

  return findings;
};

interface DeterminismMocks {
  clock: boolean;
  dateNow: boolean;
  random: boolean;
}

const TEST_FRAMEWORK_GLOBALS = new Set(['jest', 'vi']);
const CLEANUP_HOOKS = new Set(['afterEach', 'afterAll']);
const LIFECYCLE_HOOKS = new Set(['beforeEach', 'afterEach', 'beforeAll', 'afterAll']);

function hookNameOf(call: ts.CallExpression): string | null {
  const callee = call.expression;
  if (ts.isIdentifier(callee) && LIFECYCLE_HOOKS.has(callee.text)) {
    return callee.text;
  }
  if (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    (callee.expression.text === 'test' || callee.expression.text === 'it') &&
    LIFECYCLE_HOOKS.has(callee.name.text)
  ) {
    return callee.name.text;
  }
  return null;
}

function unwrapParens(expr: ts.Expression): ts.Expression {
  let current = expr;
  while (ts.isParenthesizedExpression(current)) {
    current = current.expression;
  }
  return current;
}

function isGlobalOrNamedIdentifier(expr: ts.Expression, targetName: string): boolean {
  const current = unwrapParens(expr);
  if (ts.isIdentifier(current)) {
    return current.text === targetName;
  }
  if (
    ts.isPropertyAccessExpression(current) &&
    ts.isIdentifier(current.expression) &&
    GLOBAL_TIMER_HOSTS.has(current.expression.text)
  ) {
    return current.name.text === targetName;
  }
  return false;
}

function isSpyOnCall(
  node: ts.CallExpression,
  targetObject: string,
  methodLiteral?: string,
): boolean {
  const callee = node.expression;
  const isFrameworkSpy =
    (ts.isPropertyAccessExpression(callee) &&
      ts.isIdentifier(callee.expression) &&
      TEST_FRAMEWORK_GLOBALS.has(callee.expression.text) &&
      callee.name.text === 'spyOn') ||
    (ts.isIdentifier(callee) && callee.text === 'spyOn');
  const isSinonStub =
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === 'sinon' &&
    (callee.name.text === 'stub' || callee.name.text === 'spy');

  if (!isFrameworkSpy && !isSinonStub) return false;

  const firstArg = node.arguments[0];
  const secondArg = node.arguments[1];
  if (!firstArg || !secondArg || !ts.isStringLiteralLike(secondArg)) return false;

  if (methodLiteral !== undefined) {
    return isGlobalOrNamedIdentifier(firstArg, targetObject) && secondArg.text === methodLiteral;
  }

  const target = unwrapParens(firstArg);
  return (
    ts.isIdentifier(target) &&
    GLOBAL_TIMER_HOSTS.has(target.text) &&
    secondArg.text === targetObject
  );
}

function isClockMockCall(node: ts.CallExpression): boolean {
  const callee = node.expression;
  if (ts.isIdentifier(callee) && callee.text === 'setSystemTime') {
    return true;
  }
  if (ts.isPropertyAccessExpression(callee)) {
    const method = callee.name.text;
    if (method === 'setSystemTime') {
      return true;
    }
    if (
      method === 'useFakeTimers' &&
      ts.isIdentifier(callee.expression) &&
      (TEST_FRAMEWORK_GLOBALS.has(callee.expression.text) || callee.expression.text === 'sinon')
    ) {
      return true;
    }
  }
  return isSpyOnCall(node, 'Date');
}

function collectDeterminismMocks(root: ts.Node, includeNestedTests: boolean): DeterminismMocks {
  const mocks: DeterminismMocks = { clock: false, dateNow: false, random: false };

  function visit(node: ts.Node): void {
    if (node !== root && ts.isCallExpression(node) && !isCurriedCallPrefix(node)) {
      const hookName = hookNameOf(node);
      if (hookName !== null) {
        if (CLEANUP_HOOKS.has(hookName)) return;
      } else if (!includeNestedTests && (isSuiteCall(node) || isTestCall(node))) {
        return;
      }
    }

    if (ts.isCallExpression(node)) {
      if (isClockMockCall(node)) mocks.clock = true;
      if (isSpyOnCall(node, 'Date', 'now')) mocks.dateNow = true;
      if (isSpyOnCall(node, 'Math', 'random')) mocks.random = true;
    }

    node.forEachChild(visit);
  }

  visit(root);
  return mocks;
}

function mergeDeterminismMocks(a: DeterminismMocks, b: DeterminismMocks): DeterminismMocks {
  return {
    clock: a.clock || b.clock,
    dateNow: a.dateNow || b.dateNow,
    random: a.random || b.random,
  };
}

function isExpectOrAssertOuterCall(node: ts.CallExpression): boolean {
  const callee = node.expression;
  const rootName = calleeName(callee);
  if (rootName !== 'expect' && rootName !== 'assert') {
    return false;
  }
  if (rootName === 'assert' && !ts.isPropertyAccessExpression(callee)) {
    return false;
  }
  if (isAssertionPlanCall(node)) {
    return false;
  }
  if (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === 'expect' &&
    callee.name.text === 'extend'
  ) {
    return false;
  }
  if (node.parent && ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node) {
    return false;
  }
  if (node.parent && ts.isCallExpression(node.parent) && node.parent.expression === node) {
    return false;
  }
  return true;
}

function findUnmockedInputsInAssertion(
  assertionNode: ts.CallExpression,
  mocks: DeterminismMocks,
): string[] {
  const inputs = new Set<string>();

  walk(assertionNode, (node) => {
    if (ts.isCallExpression(node)) {
      if (ts.isPropertyAccessExpression(node.expression) && node.arguments.length === 0) {
        const method = node.expression.name.text;
        const target = node.expression.expression;
        if (method === 'random' && isGlobalOrNamedIdentifier(target, 'Math') && !mocks.random) {
          inputs.add('Math.random()');
        } else if (
          method === 'now' &&
          isGlobalOrNamedIdentifier(target, 'Date') &&
          !mocks.clock &&
          !mocks.dateNow
        ) {
          inputs.add('Date.now()');
        }
      }
      return;
    }

    if (
      ts.isNewExpression(node) &&
      isGlobalOrNamedIdentifier(node.expression, 'Date') &&
      (!node.arguments || node.arguments.length === 0) &&
      !mocks.clock
    ) {
      inputs.add('new Date()');
    }
  });

  return Array.from(inputs);
}

function formatDeterminismHint(inputs: readonly string[]): string {
  const hasRandom = inputs.includes('Math.random()');
  const hasClock = inputs.some((input) => input !== 'Math.random()');

  if (hasRandom && hasClock) {
    return 'Mock both clock and randomness (e.g. jest.useFakeTimers() / vi.useFakeTimers() / setSystemTime(...) and jest.spyOn(Math, "random") / vi.spyOn(Math, "random")), or pass deterministic fixed values.';
  }
  if (hasRandom) {
    return 'Stub Math.random (e.g. jest.spyOn(Math, "random").mockReturnValue(0.5) or vi.spyOn(Math, "random")) or inject a seeded PRNG.';
  }
  return 'Mock the system clock (e.g. jest.useFakeTimers() / vi.useFakeTimers() / setSystemTime(...)) or compare against a fixed timestamp/Date.';
}

/**
 * Flags assertions (`expect(...)`, `assert.*`) inside `it`/`test` blocks that
 * directly invoke unseeded/unmocked `Math.random()`, `Date.now()`, or `new Date()`
 * without arguments when no clock or random mocking is present in the test or
 * enclosing suite.
 */
export const nonDeterministicTestInput: Rule = (context) => {
  const findings: Finding[] = [];

  function inspectTest(testNode: ts.CallExpression, inheritedMocks: DeterminismMocks): void {
    const testBody = bodyOf(testNode);
    if (!testBody) return;

    const testMocks = mergeDeterminismMocks(
      inheritedMocks,
      collectDeterminismMocks(testBody, true),
    );
    const title = titleOf(testNode);

    function visitAssertions(node: ts.Node): void {
      if (ts.isCallExpression(node) && isExpectOrAssertOuterCall(node)) {
        const inputs = findUnmockedInputsInAssertion(node, testMocks);
        if (inputs.length > 0) {
          findings.push(
            finding(
              context,
              node,
              'non-deterministic-test-input',
              'P2',
              `Assertion in "${title}" directly invokes non-deterministic ${inputs.join(', ')} without mocking.`,
              formatDeterminismHint(inputs),
            ),
          );
        }
        return;
      }
      node.forEachChild(visitAssertions);
    }

    visitAssertions(testBody);
  }

  function inspectScope(scopeRoot: ts.Node, inheritedMocks: DeterminismMocks): void {
    const suiteMocks = mergeDeterminismMocks(
      inheritedMocks,
      collectDeterminismMocks(scopeRoot, false),
    );

    function visit(node: ts.Node): void {
      if (node !== scopeRoot && ts.isCallExpression(node) && !isCurriedCallPrefix(node)) {
        if (hookNameOf(node) !== null) {
          return;
        }
        if (isSuiteCall(node)) {
          const suiteBody = bodyOf(node);
          if (suiteBody) {
            inspectScope(suiteBody, suiteMocks);
          }
          return;
        }
        if (isTestCall(node)) {
          inspectTest(node, suiteMocks);
          return;
        }
      }
      node.forEachChild(visit);
    }

    visit(scopeRoot);
  }

  inspectScope(context.source, { clock: false, dateNow: false, random: false });
  return findings;
};

const MUTATING_COLLECTION_METHODS = new Set([
  'push',
  'pop',
  'shift',
  'unshift',
  'splice',
  'sort',
  'reverse',
  'fill',
  'copyWithin',
  'add',
  'set',
  'delete',
  'clear',
]);

const RESET_METHODS = new Set(['clear', 'reset', 'resetAll', 'restore']);

function collectBindingNames(name: ts.BindingName | ts.Expression, out: Set<string>): void {
  if (ts.isIdentifier(name)) {
    out.add(name.text);
    return;
  }
  if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) {
    for (const element of name.elements) {
      if (ts.isBindingElement(element)) {
        collectBindingNames(element.name, out);
      }
    }
    return;
  }
  if (ts.isArrayLiteralExpression(name)) {
    for (const element of name.elements) {
      collectBindingNames(element, out);
    }
    return;
  }
  if (ts.isObjectLiteralExpression(name)) {
    for (const prop of name.properties) {
      if (ts.isShorthandPropertyAssignment(prop)) {
        out.add(prop.name.text);
      } else if (ts.isPropertyAssignment(prop)) {
        collectBindingNames(prop.initializer, out);
      } else if (ts.isSpreadAssignment(prop)) {
        collectBindingNames(prop.expression, out);
      }
    }
    return;
  }
  if (ts.isSpreadElement(name)) {
    collectBindingNames(name.expression, out);
  } else if (ts.isParenthesizedExpression(name)) {
    collectBindingNames(name.expression, out);
  }
}

type FunctionWithBody =
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration
  | ts.GetAccessorDeclaration
  | ts.SetAccessorDeclaration
  | ts.ConstructorDeclaration;

function isFunctionWithBody(node: ts.Node): node is FunctionWithBody {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) ||
    ts.isConstructorDeclaration(node)
  );
}

function collectFunctionVarDeclarations(root: ts.Node, out: Set<string>): void {
  function visit(node: ts.Node): void {
    if (node !== root && isFunctionWithBody(node)) return;
    if (
      ts.isVariableStatement(node) &&
      (node.declarationList.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) === 0
    ) {
      for (const decl of node.declarationList.declarations) {
        collectBindingNames(decl.name, out);
      }
    } else if (
      ts.isForStatement(node) &&
      node.initializer &&
      ts.isVariableDeclarationList(node.initializer) &&
      (node.initializer.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) === 0
    ) {
      for (const decl of node.initializer.declarations) {
        collectBindingNames(decl.name, out);
      }
    }
    node.forEachChild(visit);
  }

  visit(root);
}

function collectChildScopeShadows(node: ts.Node, isScopeRoot: boolean): Set<string> {
  const shadows = new Set<string>();
  if (isScopeRoot) return shadows;

  if (isFunctionWithBody(node)) {
    for (const param of node.parameters) {
      collectBindingNames(param.name, shadows);
    }
    if ((ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) && node.name) {
      shadows.add(node.name.text);
    }
    if (node.body) {
      collectFunctionVarDeclarations(node.body, shadows);
    }
  }

  if (ts.isBlock(node)) {
    for (const stmt of node.statements) {
      if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          collectBindingNames(decl.name, shadows);
        }
      } else if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) && stmt.name) {
        shadows.add(stmt.name.text);
      }
    }
  } else if (ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node)) {
    if (node.initializer && ts.isVariableDeclarationList(node.initializer)) {
      for (const decl of node.initializer.declarations) {
        collectBindingNames(decl.name, shadows);
      }
    }
  } else if (ts.isCatchClause(node) && node.variableDeclaration) {
    collectBindingNames(node.variableDeclaration.name, shadows);
  }

  return shadows;
}

function rootIdentifierText(expr: ts.Expression): string | null {
  let current = expr;
  while (true) {
    if (
      ts.isParenthesizedExpression(current) ||
      ts.isNonNullExpression(current) ||
      ts.isAsExpression(current)
    ) {
      current = current.expression;
    } else if (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) {
      current = current.expression;
    } else {
      break;
    }
  }
  return ts.isIdentifier(current) ? current.text : null;
}

function isAssignmentOperator(kind: ts.SyntaxKind): boolean {
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
}

function isIncrementOrDecrement(node: ts.Node): node is ts.PrefixUnaryExpression | ts.PostfixUnaryExpression {
  return (
    (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
    (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)
  );
}

function isAsyncOrFluentApiCall(call: ts.CallExpression): boolean {
  if (call.parent && ts.isAwaitExpression(call.parent)) {
    return true;
  }
  return Boolean(
    call.parent && ts.isPropertyAccessExpression(call.parent) && call.parent.expression === call,
  );
}

function collectLocalFunctions(
  statements: readonly ts.Statement[],
  inherited: ReadonlyMap<string, ts.FunctionLikeDeclaration>,
): Map<string, ts.FunctionLikeDeclaration> {
  const helpers = new Map<string, ts.FunctionLikeDeclaration>(inherited);

  for (const stmt of statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name && stmt.body) {
      helpers.set(stmt.name.text, stmt);
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (
          ts.isIdentifier(decl.name) &&
          decl.initializer &&
          (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))
        ) {
          helpers.set(decl.name.text, decl.initializer);
        }
      }
    }
  }

  return helpers;
}

interface ResetStatus {
  directReset: boolean;
  collectionOrPropReset: boolean;
}

function inspectHookResets(
  root: ts.Node,
  varName: string,
  localHelpers: ReadonlyMap<string, ts.FunctionLikeDeclaration>,
  visitedHelpers: Set<string>,
  result: ResetStatus,
): void {
  function visit(node: ts.Node): void {
    const childShadows = collectChildScopeShadows(node, false);
    if (childShadows.has(varName)) return;

    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const left = unwrapParens(node.left);
      if (ts.isIdentifier(left) && left.text === varName) {
        result.directReset = true;
      } else if (ts.isArrayLiteralExpression(left) || ts.isObjectLiteralExpression(left)) {
        const assigned = new Set<string>();
        collectBindingNames(left, assigned);
        if (assigned.has(varName)) {
          result.directReset = true;
        }
      } else if (ts.isPropertyAccessExpression(left) || ts.isElementAccessExpression(left)) {
        if (rootIdentifierText(left) === varName) {
          const isNonZeroLength =
            ts.isPropertyAccessExpression(left) &&
            left.name.text === 'length' &&
            !(ts.isNumericLiteral(node.right) && node.right.text === '0');
          if (!isNonZeroLength) {
            result.collectionOrPropReset = true;
          }
        }
      }
    } else if (ts.isCallExpression(node)) {
      if (ts.isPropertyAccessExpression(node.expression)) {
        const method = node.expression.name.text;
        const target = node.expression.expression;
        if (rootIdentifierText(target) === varName) {
          const isZeroSplice =
            method === 'splice' &&
            node.arguments[0] !== undefined &&
            ts.isNumericLiteral(node.arguments[0]) &&
            node.arguments[0].text === '0';
          if (RESET_METHODS.has(method) || isZeroSplice) {
            result.collectionOrPropReset = true;
          }
        }
      } else if (ts.isIdentifier(node.expression)) {
        const helperName = node.expression.text;
        const helperFn = localHelpers.get(helperName);
        if (helperFn && !visitedHelpers.has(helperName)) {
          visitedHelpers.add(helperName);
          inspectHookResets(helperFn, varName, localHelpers, visitedHelpers, result);
        }
      }
    }

    node.forEachChild(visit);
  }

  visit(root);
}

interface ScopeHooksSummary {
  beforeEach: ResetStatus;
  afterEach: ResetStatus;
}

function collectDirectHooksInScope(
  scopeRoot: ts.Node,
  varName: string,
  localHelpers: ReadonlyMap<string, ts.FunctionLikeDeclaration>,
): ScopeHooksSummary {
  const summary: ScopeHooksSummary = {
    beforeEach: { directReset: false, collectionOrPropReset: false },
    afterEach: { directReset: false, collectionOrPropReset: false },
  };

  function visit(node: ts.Node): void {
    if (node !== scopeRoot) {
      if (ts.isCallExpression(node) && !isCurriedCallPrefix(node)) {
        const hookName = hookNameOf(node);
        if (hookName !== null) {
          if (hookName === 'beforeEach' || hookName === 'afterEach') {
            const arg = node.arguments[0];
            const target = summary[hookName];
            if (arg && (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg))) {
              inspectHookResets(arg, varName, localHelpers, new Set(), target);
            } else if (arg && ts.isIdentifier(arg)) {
              const helperFn = localHelpers.get(arg.text);
              if (helperFn) {
                inspectHookResets(helperFn, varName, localHelpers, new Set([arg.text]), target);
              }
            }
          }
          return;
        }
        if (isSuiteCall(node) || isTestCall(node)) return;
      }
      if (isFunctionWithBody(node)) return;
    }

    node.forEachChild(visit);
  }

  visit(scopeRoot);
  return summary;
}

interface TestMutationInfo {
  readonly direct: boolean;
  readonly property: boolean;
  readonly hookChain: readonly ScopeHooksSummary[];
}

function inspectTestMutations(
  testBody: ts.Node,
  varName: string,
): { direct: boolean; property: boolean } {
  let direct = false;
  let property = false;

  function visit(node: ts.Node): void {
    const childShadows = collectChildScopeShadows(node, false);
    if (childShadows.has(varName)) return;

    if (ts.isBinaryExpression(node) && isAssignmentOperator(node.operatorToken.kind)) {
      const left = unwrapParens(node.left);
      if (ts.isIdentifier(left) && left.text === varName) {
        direct = true;
      } else if (ts.isArrayLiteralExpression(left) || ts.isObjectLiteralExpression(left)) {
        const assigned = new Set<string>();
        collectBindingNames(left, assigned);
        if (assigned.has(varName)) {
          direct = true;
        }
      } else if (
        (ts.isPropertyAccessExpression(left) || ts.isElementAccessExpression(left)) &&
        rootIdentifierText(left) === varName
      ) {
        property = true;
      }
    } else if (isIncrementOrDecrement(node)) {
      const operand = unwrapParens(node.operand);
      if (ts.isIdentifier(operand) && operand.text === varName) {
        direct = true;
      } else if (
        (ts.isPropertyAccessExpression(operand) || ts.isElementAccessExpression(operand)) &&
        rootIdentifierText(operand) === varName
      ) {
        property = true;
      }
    } else if (ts.isDeleteExpression(node)) {
      const target = unwrapParens(node.expression);
      if (
        (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) &&
        rootIdentifierText(target) === varName
      ) {
        property = true;
      }
    } else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const obj = node.expression.expression;
      const method = node.expression.name.text;
      if (MUTATING_COLLECTION_METHODS.has(method) && rootIdentifierText(obj) === varName) {
        if ((method === 'set' || method === 'delete' || method === 'add') && isAsyncOrFluentApiCall(node)) {
          // Async HTTP/DB client calls like `await api.delete('/item')` are not Set/Map mutations.
        } else {
          property = true;
        }
      } else if (
        ts.isIdentifier(obj) &&
        obj.text === 'Object' &&
        method === 'assign' &&
        node.arguments[0] &&
        rootIdentifierText(node.arguments[0]) === varName
      ) {
        property = true;
      }
    }

    node.forEachChild(visit);
  }

  visit(testBody);
  return { direct, property };
}

function statusResetsVariable(status: ResetStatus, requiresDirectReset: boolean): boolean {
  return requiresDirectReset ? status.directReset : status.directReset || status.collectionOrPropReset;
}

function areMutationsProtectedByHooks(mutations: readonly TestMutationInfo[]): boolean {
  const requiresDirectReset = mutations.some((m) => m.direct);

  const rootHooks = mutations[0]?.hookChain[0];
  if (
    rootHooks &&
    (statusResetsVariable(rootHooks.beforeEach, requiresDirectReset) ||
      statusResetsVariable(rootHooks.afterEach, requiresDirectReset))
  ) {
    return true;
  }

  const allHaveBeforeEach = mutations.every((m) =>
    m.hookChain.some((h) => statusResetsVariable(h.beforeEach, requiresDirectReset)),
  );
  if (allHaveBeforeEach) return true;

  const allHaveAfterEach = mutations.every((m) =>
    m.hookChain.some((h) => statusResetsVariable(h.afterEach, requiresDirectReset)),
  );
  if (allHaveAfterEach) return true;

  const minDepth = Math.min(...mutations.map((m) => m.hookChain.length));
  for (let depth = 1; depth < minDepth; depth += 1) {
    const first = mutations[0]?.hookChain[depth];
    if (first && mutations.every((m) => m.hookChain[depth] === first)) {
      if (
        statusResetsVariable(first.beforeEach, requiresDirectReset) ||
        statusResetsVariable(first.afterEach, requiresDirectReset)
      ) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Detects module- or describe-scoped `let` variables mutated inside multiple
 * `it`/`test` bodies without a `beforeEach`/`afterEach` hook resetting them,
 * which causes order-dependent test pollution.
 */
export const sharedMutableTestState: Rule = (context) => {
  const findings: Finding[] = [];

  function inspectVariableInScope(
    scopeRoot: ts.SourceFile | ts.Block,
    varName: string,
    declNode: ts.VariableDeclaration,
    localHelpers: ReadonlyMap<string, ts.FunctionLikeDeclaration>,
  ): void {
    const mutations: TestMutationInfo[] = [];

    function walkSubtree(
      node: ts.Node,
      currentScope: ts.Node,
      currentHelpers: ReadonlyMap<string, ts.FunctionLikeDeclaration>,
      hookChain: ScopeHooksSummary[],
    ): void {
      if (node !== scopeRoot) {
        const shadows = collectChildScopeShadows(node, false);
        if (shadows.has(varName)) return;

        if (ts.isCallExpression(node) && !isCurriedCallPrefix(node)) {
          if (hookNameOf(node) !== null) return;

          if (isSuiteCall(node)) {
            const suiteFn = testCallbackOf(node);
            if (suiteFn && ts.isBlock(suiteFn.body)) {
              const suiteFnShadows = collectChildScopeShadows(suiteFn, false);
              if (suiteFnShadows.has(varName)) return;
              const suiteShadows = collectChildScopeShadows(suiteFn.body, false);
              if (suiteShadows.has(varName)) return;

              const nestedHelpers = collectLocalFunctions(suiteFn.body.statements, currentHelpers);
              const suiteHooks = collectDirectHooksInScope(suiteFn.body, varName, nestedHelpers);
              walkSubtree(suiteFn.body, suiteFn.body, nestedHelpers, [...hookChain, suiteHooks]);
            }
            return;
          }

          if (isTestCall(node)) {
            const testFn = testCallbackOf(node);
            if (testFn) {
              const testMutation = inspectTestMutations(testFn, varName);
              if (testMutation.direct || testMutation.property) {
                mutations.push({
                  ...testMutation,
                  hookChain: [...hookChain],
                });
              }
            }
            return;
          }
        }
      }

      node.forEachChild((child) => walkSubtree(child, currentScope, currentHelpers, hookChain));
    }

    const rootHooks = collectDirectHooksInScope(scopeRoot, varName, localHelpers);
    walkSubtree(scopeRoot, scopeRoot, localHelpers, [rootHooks]);

    if (mutations.length < 2) return;
    if (areMutationsProtectedByHooks(mutations)) return;

    findings.push(
      finding(
        context,
        declNode,
        'shared-mutable-test-state',
        'P2',
        `Shared mutable "let ${varName}" is mutated across ${mutations.length} tests without a beforeEach/afterEach reset hook.`,
        `Reset "${varName}" in beforeEach()/afterEach(), or declare a fresh local variable inside each test to prevent order-dependent test pollution.`,
      ),
    );
  }

  function analyzeScope(
    scopeRoot: ts.SourceFile | ts.Block,
    inheritedHelpers: ReadonlyMap<string, ts.FunctionLikeDeclaration>,
  ): void {
    const localHelpers = collectLocalFunctions(scopeRoot.statements, inheritedHelpers);

    for (const stmt of scopeRoot.statements) {
      if (
        ts.isVariableStatement(stmt) &&
        (stmt.declarationList.flags & ts.NodeFlags.Let) !== 0
      ) {
        for (const decl of stmt.declarationList.declarations) {
          const names = new Set<string>();
          collectBindingNames(decl.name, names);
          for (const name of names) {
            inspectVariableInScope(scopeRoot, name, decl, localHelpers);
          }
        }
      }
    }

    function visitChildSuites(node: ts.Node): void {
      if (node !== scopeRoot && ts.isCallExpression(node) && !isCurriedCallPrefix(node)) {
        if (hookNameOf(node) !== null) return;

        if (isSuiteCall(node)) {
          const suiteBody = bodyOf(node);
          if (suiteBody && ts.isBlock(suiteBody)) {
            analyzeScope(suiteBody, localHelpers);
          }
          return;
        }
        if (isTestCall(node)) {
          return;
        }
      }
      node.forEachChild(visitChildSuites);
    }

    visitChildSuites(scopeRoot);
  }

  analyzeScope(context.source, new Map());
  return findings;
};

const DONE_CALLBACK_NAMES = new Set(['done', 'cb', 'callback', 'finish', 'end']);

function hasParameterizedTestModifier(expression: ts.Expression): boolean {
  if (ts.isPropertyAccessExpression(expression)) {
    const name = expression.name.text;
    if (name === 'each' || name === 'for') return true;
    return hasParameterizedTestModifier(expression.expression);
  }
  if (ts.isCallExpression(expression)) {
    return hasParameterizedTestModifier(expression.expression);
  }
  if (ts.isTaggedTemplateExpression(expression)) {
    return hasParameterizedTestModifier(expression.tag);
  }
  return false;
}

function usesTestContextFramework(source: ts.SourceFile): boolean {
  return source.statements.some(
    (statement) =>
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteralLike(statement.moduleSpecifier) &&
      (statement.moduleSpecifier.text === 'node:test' || statement.moduleSpecifier.text === 'ava'),
  );
}

/**
 * Flags `it`/`test` blocks declaring an `async` modifier alongside a callback
 * parameter (`done`, `cb`, etc.).
 *
 * Combining `async` with a completion callback hangs Jest/Vitest/Mocha or
 * triggers double-resolution race errors.
 */
export const asyncTestWithDoneCallback: Rule = (context) => {
  const findings: Finding[] = [];
  const hasContextFramework = usesTestContextFramework(context.source);

  walk(context.source, (node) => {
    if (!isTestCall(node) || isCurriedCallPrefix(node)) return;
    const callback = testCallbackOf(node);
    if (!callback) return;

    const isAsync = Boolean(
      callback.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword),
    );
    if (!isAsync || callback.parameters.length === 0) return;

    const isParameterized = hasParameterizedTestModifier(node.expression);

    for (const param of callback.parameters) {
      if (param.dotDotDotToken) continue;
      if (!ts.isIdentifier(param.name)) continue;

      const paramName = param.name.text;
      if (paramName === 'this') continue;

      const isExplicitDoneName = DONE_CALLBACK_NAMES.has(paramName.toLowerCase());
      if ((isParameterized || hasContextFramework) && !isExplicitDoneName) {
        continue;
      }

      findings.push(
        finding(
          context,
          callback,
          'async-test-with-done-callback',
          'P1',
          `Test "${titleOf(node)}" combines async with a "${paramName}" callback parameter, which causes Jest/Vitest/Mocha hangs or double-resolution errors.`,
          `Remove the "${paramName}" parameter and await/return the Promise, or drop the "async" modifier if using callback completion.`,
        ),
      );
      break;
    }
  });

  return findings;
};

const WEAK_MOCK_MATCHERS = new Set(['toHaveBeenCalled', 'toBeCalled']);

const STRONG_MOCK_MATCHERS = new Set([
  'toHaveBeenCalledWith',
  'toBeCalledWith',
  'toHaveBeenCalledTimes',
  'toBeCalledTimes',
  'toHaveBeenLastCalledWith',
  'lastCalledWith',
  'toHaveBeenNthCalledWith',
  'nthCalledWith',
  'toHaveBeenCalledExactlyOnceWith',
  'toHaveBeenCalledOnce',
]);

function unwrapTypeAndParens(expr: ts.Expression): ts.Expression {
  let current = expr;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function normalizeTargetKey(expr: ts.Expression, source: ts.SourceFile): string {
  return unwrapTypeAndParens(expr).getText(source).replace(/\s+/g, ' ').trim();
}

function extractMockCallsBaseTarget(
  subject: ts.Expression,
  source: ts.SourceFile,
): string | null {
  let current = unwrapTypeAndParens(subject);
  while (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) {
    if (ts.isPropertyAccessExpression(current)) {
      const prop = current.name.text;
      if (
        (prop === 'calls' || prop === 'lastCall') &&
        ts.isPropertyAccessExpression(current.expression) &&
        current.expression.name.text === 'mock'
      ) {
        return normalizeTargetKey(current.expression.expression, source);
      }
    }
    current = unwrapTypeAndParens(current.expression);
  }
  return null;
}

interface ParsedMockExpectCall {
  readonly subject: ts.Expression;
  readonly matcher: string;
  readonly hasNot: boolean;
}

function parseMockExpectCall(node: ts.CallExpression): ParsedMockExpectCall | null {
  if (!ts.isPropertyAccessExpression(node.expression)) return null;

  const matcher = node.expression.name.text;
  let hasNot = false;
  let current: ts.Expression = node.expression.expression;

  while (ts.isPropertyAccessExpression(current)) {
    const modifier = current.name.text;
    if (modifier === 'not') {
      hasNot = true;
    } else if (modifier !== 'resolves' && modifier !== 'rejects') {
      return null;
    }
    current = current.expression;
  }

  if (!ts.isCallExpression(current) || calleeName(current.expression) !== 'expect') {
    return null;
  }

  const subject = current.arguments[0];
  if (!subject) return null;

  return { subject, matcher, hasNot };
}

/**
 * Flags spy/mock assertions that only verify invocation via `.toHaveBeenCalled()`
 * or `.toBeCalled()` without asserting arguments (`.toHaveBeenCalledWith(...)`)
 * or call frequency (`.toHaveBeenCalledTimes(...)`) anywhere for that spy in
 * the test.
 */
export const weakMockCallAssertion: Rule = (context) => {
  const findings: Finding[] = [];

  walk(context.source, (node) => {
    if (!isTestCall(node) || isCurriedCallPrefix(node)) return;
    const body = bodyOf(node);
    if (!body) return;

    const weakCalls: { call: ts.CallExpression; targetKey: string; matcher: string }[] = [];
    const strongTargets = new Set<string>();

    function visitBody(inner: ts.Node): void {
      if (inner !== body && isTestCall(inner)) return;

      if (ts.isCallExpression(inner)) {
        const parsed = parseMockExpectCall(inner);
        if (parsed) {
          const targetKey = normalizeTargetKey(parsed.subject, context.source);
          if (WEAK_MOCK_MATCHERS.has(parsed.matcher)) {
            if (!parsed.hasNot) {
              weakCalls.push({ call: inner, targetKey, matcher: parsed.matcher });
            }
          } else if (STRONG_MOCK_MATCHERS.has(parsed.matcher)) {
            strongTargets.add(targetKey);
          } else {
            const mockCallsBase = extractMockCallsBaseTarget(parsed.subject, context.source);
            if (mockCallsBase !== null) {
              strongTargets.add(mockCallsBase);
            }
          }
        }
      }

      inner.forEachChild(visitBody);
    }

    visitBody(body);

    for (const weak of weakCalls) {
      if (strongTargets.has(weak.targetKey)) continue;

      findings.push(
        finding(
          context,
          weak.call,
          'weak-mock-call-assertion',
          'P2',
          `Weak mock assertion: expect(${weak.targetKey}).${weak.matcher}() only checks that the spy was called, not its arguments or call count.`,
          `Add .toHaveBeenCalledWith(...) or .toHaveBeenCalledTimes(...) for "${weak.targetKey}" so wrong arguments or excess calls fail the test.`,
        ),
      );
    }
  });

  return findings;
};

function isFunctionScopeBoundary(node: ts.Node): boolean {
  return (
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isClassExpression(node)
  );
}

function statementContainsDirectAssertion(
  node: ts.Node,
  assertionHelpers?: ReadonlySet<string>,
): boolean {
  let found = false;

  function visit(current: ts.Node): void {
    if (found) return;
    if (current !== node && isFunctionScopeBoundary(current)) return;
    if (ts.isConditionalExpression(current)) return;
    if (
      ts.isBinaryExpression(current) &&
      (current.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
        current.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
        current.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
    ) {
      visit(current.left);
      return;
    }

    if (ts.isCallExpression(current) && isAssertionCallNode(current, assertionHelpers)) {
      found = true;
      return;
    }

    current.forEachChild(visit);
  }

  visit(node);
  return found;
}

function collectEarlyReturnsBeforeAssertion(
  body: ts.Block,
  assertionHelpers?: ReadonlySet<string>,
): ts.ReturnStatement[] {
  const earlyReturns: ts.ReturnStatement[] = [];

  function scanStatement(stmt: ts.Statement, asserted: boolean): void {
    if (ts.isReturnStatement(stmt)) {
      if (asserted) return;
      if (stmt.expression && containsAssertion(stmt.expression, assertionHelpers)) return;
      earlyReturns.push(stmt);
      return;
    }

    if (ts.isBlock(stmt)) {
      let localAsserted = asserted;
      for (const child of stmt.statements) {
        scanStatement(child, localAsserted);
        if (
          !localAsserted &&
          (ts.isExpressionStatement(child) || ts.isVariableStatement(child)) &&
          statementContainsDirectAssertion(child, assertionHelpers)
        ) {
          localAsserted = true;
        }
      }
      return;
    }

    if (asserted) return;

    if (ts.isIfStatement(stmt)) {
      scanStatement(stmt.thenStatement, false);
      if (stmt.elseStatement) {
        scanStatement(stmt.elseStatement, false);
      }
      return;
    }

    if (ts.isSwitchStatement(stmt)) {
      for (const clause of stmt.caseBlock.clauses) {
        let clauseAsserted = false;
        for (const child of clause.statements) {
          scanStatement(child, clauseAsserted);
          if (
            !clauseAsserted &&
            (ts.isExpressionStatement(child) || ts.isVariableStatement(child)) &&
            statementContainsDirectAssertion(child, assertionHelpers)
          ) {
            clauseAsserted = true;
          }
        }
      }
      return;
    }

    if (
      ts.isForStatement(stmt) ||
      ts.isForInStatement(stmt) ||
      ts.isForOfStatement(stmt) ||
      ts.isWhileStatement(stmt) ||
      ts.isDoStatement(stmt)
    ) {
      scanStatement(stmt.statement, false);
      return;
    }

    if (ts.isTryStatement(stmt)) {
      scanStatement(stmt.tryBlock, asserted);
      if (stmt.catchClause) {
        scanStatement(stmt.catchClause.block, false);
      }
      if (stmt.finallyBlock) {
        scanStatement(stmt.finallyBlock, false);
      }
      return;
    }

    if (ts.isLabeledStatement(stmt)) {
      scanStatement(stmt.statement, asserted);
    }
  }

  scanStatement(body, false);
  return earlyReturns;
}

/**
 * Flags early `return` statements inside a test body that can exit before any
 * assertion executes without an assertion plan guard (`expect.assertions()` or
 * `expect.hasAssertions()`).
 */
export const earlyReturnBeforeAssertion: Rule = (context) => {
  const findings: Finding[] = [];

  walk(context.source, (node) => {
    if (!isTestCall(node) || isCurriedCallPrefix(node)) return;
    const body = bodyOf(node);
    if (!body || !ts.isBlock(body)) return;

    if (hasAssertionPlanGuard(body)) return;
    if (!containsAssertion(body, context.assertionHelpers)) return;

    const earlyReturns = collectEarlyReturnsBeforeAssertion(body, context.assertionHelpers);
    for (const ret of earlyReturns) {
      findings.push(
        finding(
          context,
          ret,
          'early-return-before-assertion',
          'P1',
          `Test "${titleOf(node)}" can return early before any assertion executes.`,
          'Throw an explicit error, assert the precondition before returning, or declare expect.hasAssertions() / expect.assertions(n).',
        ),
      );
    }
  });

  return findings;
};

type ClockApiName = 'Date.now()' | 'new Date()' | 'performance.now()';

interface ClockMockState {
  fakeTimers: boolean;
  dateClassSpy: boolean;
  dateClassStubGlobal: boolean;
  dateNowSpy: boolean;
  performanceClassSpy: boolean;
  performanceStubGlobal: boolean;
  performanceNowSpy: boolean;
}

type ClockControlEffect =
  | 'enableFakeTimers'
  | 'disableFakeTimers'
  | 'spyDateClass'
  | 'spyDateNow'
  | 'spyPerformanceClass'
  | 'spyPerformanceNow'
  | 'stubGlobalDate'
  | 'stubGlobalPerformance'
  | 'unstubAllGlobals'
  | 'restoreAllMocks'
  | 'restoreAllSinon';

interface ClockControlEvent {
  readonly pos: number;
  readonly effect: ClockControlEffect;
}

const COMPARISON_OPERATORS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);

const FAKE_TIMER_INSTALLERS = new Set(['FakeTimers', 'fakeTimers', 'lolex']);
const CLOCK_SETUP_HOOKS = new Set(['beforeEach', 'beforeAll', 'before']);
const CLOCK_CLEANUP_HOOKS = new Set(['afterEach', 'afterAll', 'after']);

function emptyClockMockState(): ClockMockState {
  return {
    fakeTimers: false,
    dateClassSpy: false,
    dateClassStubGlobal: false,
    dateNowSpy: false,
    performanceClassSpy: false,
    performanceStubGlobal: false,
    performanceNowSpy: false,
  };
}

function cloneClockMockState(state: ClockMockState): ClockMockState {
  return { ...state };
}

function applyClockControlEffect(state: ClockMockState, effect: ClockControlEffect): void {
  switch (effect) {
    case 'enableFakeTimers':
      state.fakeTimers = true;
      break;
    case 'disableFakeTimers':
      state.fakeTimers = false;
      break;
    case 'spyDateClass':
      state.dateClassSpy = true;
      break;
    case 'spyDateNow':
      state.dateNowSpy = true;
      break;
    case 'spyPerformanceClass':
      state.performanceClassSpy = true;
      break;
    case 'spyPerformanceNow':
      state.performanceNowSpy = true;
      break;
    case 'stubGlobalDate':
      state.dateClassStubGlobal = true;
      break;
    case 'stubGlobalPerformance':
      state.performanceStubGlobal = true;
      break;
    case 'unstubAllGlobals':
      state.dateClassStubGlobal = false;
      state.performanceStubGlobal = false;
      break;
    case 'restoreAllMocks':
      state.dateClassSpy = false;
      state.dateNowSpy = false;
      state.performanceClassSpy = false;
      state.performanceNowSpy = false;
      break;
    case 'restoreAllSinon':
      state.fakeTimers = false;
      state.dateClassSpy = false;
      state.dateNowSpy = false;
      state.performanceClassSpy = false;
      state.performanceNowSpy = false;
      break;
  }
}

function clockHookKindOf(call: ts.CallExpression): 'setup' | 'cleanup' | null {
  const standard = hookNameOf(call);
  if (standard !== null) {
    return CLEANUP_HOOKS.has(standard) ? 'cleanup' : 'setup';
  }
  const callee = call.expression;
  if (ts.isIdentifier(callee)) {
    if (CLOCK_SETUP_HOOKS.has(callee.text)) return 'setup';
    if (CLOCK_CLEANUP_HOOKS.has(callee.text)) return 'cleanup';
  }
  return null;
}

function classifyClockSpyCall(node: ts.CallExpression): ClockControlEffect | null {
  if (isSpyOnCall(node, 'Date', 'now')) return 'spyDateNow';
  if (isSpyOnCall(node, 'performance', 'now')) return 'spyPerformanceNow';
  if (isSpyOnCall(node, 'Date')) return 'spyDateClass';
  if (isSpyOnCall(node, 'performance')) return 'spyPerformanceClass';
  return null;
}

function classifyClockControlCall(
  node: ts.CallExpression,
  fakeTimerVars: ReadonlySet<string>,
): ClockControlEffect | null {
  const spyEffect = classifyClockSpyCall(node);
  if (spyEffect !== null) return spyEffect;

  const callee = unwrapParens(node.expression);
  if (ts.isIdentifier(callee)) {
    if (callee.text === 'useFakeTimers' || callee.text === 'setSystemTime' || callee.text === 'setFixedTime') {
      return 'enableFakeTimers';
    }
    if (callee.text === 'useRealTimers') {
      return 'disableFakeTimers';
    }
    return null;
  }

  if (!ts.isPropertyAccessExpression(callee)) return null;

  const method = callee.name.text;
  const receiver = unwrapParens(callee.expression);

  if (method === 'setSystemTime') {
    return 'enableFakeTimers';
  }

  if (ts.isIdentifier(receiver)) {
    const host = receiver.text;
    if (TEST_FRAMEWORK_GLOBALS.has(host)) {
      if (method === 'useFakeTimers') return 'enableFakeTimers';
      if (method === 'useRealTimers') return 'disableFakeTimers';
      if (method === 'restoreAllMocks') return 'restoreAllMocks';
      if (host === 'vi' && method === 'unstubAllGlobals') return 'unstubAllGlobals';
      if (host === 'vi' && method === 'stubGlobal') {
        const firstArg = node.arguments[0];
        if (firstArg && ts.isStringLiteralLike(firstArg)) {
          if (firstArg.text === 'Date') return 'stubGlobalDate';
          if (firstArg.text === 'performance') return 'stubGlobalPerformance';
        }
      }
    } else if (host === 'sinon') {
      if (method === 'useFakeTimers') return 'enableFakeTimers';
      if (method === 'restore') return 'restoreAllSinon';
    } else if (host === 'cy' && method === 'clock') {
      return 'enableFakeTimers';
    } else if (FAKE_TIMER_INSTALLERS.has(host) && method === 'install') {
      return 'enableFakeTimers';
    } else if (fakeTimerVars.has(host)) {
      if (method === 'restore' || method === 'uninstall') return 'disableFakeTimers';
    }
  } else if (ts.isPropertyAccessExpression(receiver)) {
    const subHost = receiver.name.text;
    if (subHost === 'clock') {
      if (method === 'install' || method === 'setFixedTime') return 'enableFakeTimers';
      if (method === 'uninstall') return 'disableFakeTimers';
    } else if (subHost === 'timers') {
      if (method === 'enable' || method === 'setTime') return 'enableFakeTimers';
      if (method === 'reset') return 'disableFakeTimers';
    }
  }

  return null;
}

function maybeRecordFakeTimerVar(
  node: ts.Node,
  fakeTimerVars: Set<string>,
): void {
  let targetName: string | null = null;
  let initExpr: ts.Expression | undefined;

  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
    targetName = node.name.text;
    initExpr = node.initializer;
  } else if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken
  ) {
    const left = unwrapParens(node.left);
    if (ts.isIdentifier(left)) {
      targetName = left.text;
      initExpr = node.right;
    }
  }

  if (!targetName || !initExpr) return;
  const unwrapped = unwrapTypeAndParens(initExpr);
  if (!ts.isCallExpression(unwrapped)) return;
  if (classifyClockControlCall(unwrapped, fakeTimerVars) === 'enableFakeTimers') {
    fakeTimerVars.add(targetName);
  }
}

function collectClockEvents(
  root: ts.Node,
  localHelpers: ReadonlyMap<string, ts.FunctionLikeDeclaration>,
  fakeTimerVars: Set<string>,
  mode: 'scope' | 'test',
  visitedHelpers: Set<string> = new Set(),
  fixedPos?: number,
): ClockControlEvent[] {
  const events: ClockControlEvent[] = [];

  function visit(node: ts.Node): void {
    maybeRecordFakeTimerVar(node, fakeTimerVars);

    if (node !== root) {
      if (ts.isCallExpression(node) && !isCurriedCallPrefix(node)) {
        if (mode === 'scope') {
          const hookKind = clockHookKindOf(node);
          if (hookKind === 'cleanup') return;
          if (hookKind === 'setup') {
            const arg = node.arguments[0];
            if (arg && (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg))) {
              events.push(
                ...collectClockEvents(arg, localHelpers, fakeTimerVars, 'test', visitedHelpers, -1),
              );
            } else if (arg && ts.isIdentifier(arg)) {
              const helperFn = localHelpers.get(arg.text);
              if (helperFn && !visitedHelpers.has(arg.text)) {
                const nextVisited = new Set(visitedHelpers);
                nextVisited.add(arg.text);
                events.push(
                  ...collectClockEvents(
                    helperFn,
                    localHelpers,
                    fakeTimerVars,
                    'test',
                    nextVisited,
                    -1,
                  ),
                );
              }
            }
            return;
          }
        }
        if (isSuiteCall(node) || isTestCall(node)) return;
      }

      if (isFunctionWithBody(node)) {
        if (mode === 'scope') return;
        if (ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node.parent)) {
          return;
        }
      }
    }

    if (ts.isCallExpression(node)) {
      const pos = fixedPos ?? node.getStart();
      const effect = classifyClockControlCall(node, fakeTimerVars);
      if (effect !== null) {
        events.push({ pos, effect });
      } else if (ts.isIdentifier(node.expression)) {
        const helperName = node.expression.text;
        const helperFn = localHelpers.get(helperName);
        if (helperFn && !visitedHelpers.has(helperName)) {
          const nextVisited = new Set(visitedHelpers);
          nextVisited.add(helperName);
          events.push(
            ...collectClockEvents(
              helperFn,
              localHelpers,
              fakeTimerVars,
              'test',
              nextVisited,
              pos,
            ),
          );
        }
      }
    }

    node.forEachChild(visit);
  }

  visit(root);
  return events;
}

function isUnshadowedGlobalClockRef(
  expr: ts.Expression,
  targetName: 'Date' | 'performance',
  shadowed: ReadonlySet<string>,
): boolean {
  const current = unwrapTypeAndParens(expr);
  if (ts.isIdentifier(current)) {
    return current.text === targetName && !shadowed.has(targetName);
  }
  if (
    ts.isPropertyAccessExpression(current) &&
    ts.isIdentifier(current.expression) &&
    GLOBAL_TIMER_HOSTS.has(current.expression.text)
  ) {
    return current.name.text === targetName && !shadowed.has(current.expression.text);
  }
  return false;
}

function isClockApiProtected(api: ClockApiName, state: ClockMockState): boolean {
  if (state.fakeTimers) return true;
  if (api === 'Date.now()') {
    return state.dateClassSpy || state.dateClassStubGlobal || state.dateNowSpy;
  }
  if (api === 'new Date()') {
    return state.dateClassSpy || state.dateClassStubGlobal;
  }
  return state.performanceClassSpy || state.performanceStubGlobal || state.performanceNowSpy;
}

function findUnmockedClockApis(
  root: ts.Node,
  state: ClockMockState,
  initialShadows: ReadonlySet<string>,
): ClockApiName[] {
  const apis = new Set<ClockApiName>();

  function visit(node: ts.Node, shadowed: ReadonlySet<string>): void {
    let nextShadows = shadowed;
    if (node !== root) {
      const localShadows = collectChildScopeShadows(node, false);
      if (localShadows.size > 0) {
        nextShadows = new Set([...shadowed, ...localShadows]);
      }
    }

    if (ts.isCallExpression(node) && node.arguments.length === 0) {
      const callee = unwrapTypeAndParens(node.expression);
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'now') {
        if (isUnshadowedGlobalClockRef(callee.expression, 'Date', nextShadows)) {
          if (!isClockApiProtected('Date.now()', state)) {
            apis.add('Date.now()');
          }
        } else if (isUnshadowedGlobalClockRef(callee.expression, 'performance', nextShadows)) {
          if (!isClockApiProtected('performance.now()', state)) {
            apis.add('performance.now()');
          }
        }
      }
    } else if (
      ts.isNewExpression(node) &&
      (!node.arguments || node.arguments.length === 0) &&
      isUnshadowedGlobalClockRef(node.expression, 'Date', nextShadows)
    ) {
      if (!isClockApiProtected('new Date()', state)) {
        apis.add('new Date()');
      }
    }

    node.forEachChild((child) => visit(child, nextShadows));
  }

  visit(root, initialShadows);
  return Array.from(apis);
}

function isComparisonExpression(node: ts.Node): node is ts.BinaryExpression {
  return ts.isBinaryExpression(node) && COMPARISON_OPERATORS.has(node.operatorToken.kind);
}

function isBareAssertCall(node: ts.CallExpression): boolean {
  if (!ts.isIdentifier(node.expression) || node.expression.text !== 'assert') {
    return false;
  }
  if (node.parent && ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node) {
    return false;
  }
  if (node.parent && ts.isCallExpression(node.parent) && node.parent.expression === node) {
    return false;
  }
  return true;
}

function isCustomAssertionHelperCall(
  node: ts.CallExpression,
  assertionHelpers?: ReadonlySet<string>,
): boolean {
  if (!assertionHelpers || assertionHelpers.size === 0) return false;
  const dotted = dottedCalleePath(node.expression);
  return dotted !== null && assertionHelpers.has(dotted);
}

function isCypressAssertionCall(node: ts.CallExpression): boolean {
  return (
    ts.isPropertyAccessExpression(node.expression) &&
    ASSERTION_METHODS.has(node.expression.name.text)
  );
}

function formatMutableClockHint(apis: readonly ClockApiName[]): string {
  if (apis.length === 1 && apis[0] === 'performance.now()') {
    return 'Enable fake timers (jest.useFakeTimers() / vi.useFakeTimers()), stub performance.now(), or compare against deterministic elapsed fixtures.';
  }
  return 'Enable fake timers (e.g. jest.useFakeTimers() / vi.useFakeTimers() / setSystemTime(...)), spy on the clock API, or compare against a fixed Date/timestamp fixture.';
}

/**
 * Flags unmocked wall-clock calls (`Date.now()`, `new Date()`,
 * `performance.now()`) used directly inside assertions/expectations or
 * comparisons within `it`/`test` blocks when no fake-timer setup exists in
 * the test, enclosing suite, or setup hooks.
 */
export const mutableClockWithoutFakeTimers: Rule = (context) => {
  const findings: Finding[] = [];

  function evaluateStateAt(
    baseState: ClockMockState,
    events: readonly ClockControlEvent[],
    targetPos: number,
  ): ClockMockState {
    const state = cloneClockMockState(baseState);
    for (const ev of events) {
      if (ev.pos >= targetPos) break;
      applyClockControlEffect(state, ev.effect);
    }
    return state;
  }

  function inspectTest(
    testNode: ts.CallExpression,
    suiteState: ClockMockState,
    inheritedHelpers: ReadonlyMap<string, ts.FunctionLikeDeclaration>,
    inheritedFakeVars: ReadonlySet<string>,
    inheritedShadows: ReadonlySet<string>,
  ): void {
    const testFn = testCallbackOf(testNode);
    if (!testFn) return;

    const testBody = testFn.body;
    const localHelpers = ts.isBlock(testBody)
      ? collectLocalFunctions(testBody.statements, inheritedHelpers)
      : inheritedHelpers;
    const testFakeVars = new Set(inheritedFakeVars);
    const events = collectClockEvents(testBody, localHelpers, testFakeVars, 'test').sort(
      (a, b) => a.pos - b.pos,
    );
    const title = titleOf(testNode);
    const baseShadows = new Set([
      ...inheritedShadows,
      ...collectChildScopeShadows(testFn, false),
    ]);

    function recordFinding(
      reportNode: ts.Node,
      kind: 'Assertion' | 'Comparison',
      apis: readonly ClockApiName[],
    ): void {
      findings.push(
        finding(
          context,
          reportNode,
          'mutable-clock-without-fake-timers',
          'P2',
          `${kind} in "${title}" reads mutable wall clock (${apis.join(', ')}) without fake timers.`,
          formatMutableClockHint(apis),
        ),
      );
    }

    function visitExpressions(node: ts.Node, shadowed: ReadonlySet<string>): void {
      if (node !== testBody && ts.isCallExpression(node) && !isCurriedCallPrefix(node)) {
        if (isTestCall(node) || isSuiteCall(node)) return;
      }

      let nextShadows = shadowed;
      const localShadows = collectChildScopeShadows(node, false);
      if (localShadows.size > 0) {
        nextShadows = new Set([...shadowed, ...localShadows]);
      }

      if (ts.isCallExpression(node)) {
        if (
          isExpectOrAssertOuterCall(node) ||
          isBareAssertCall(node) ||
          isCustomAssertionHelperCall(node, context.assertionHelpers)
        ) {
          const activeState = evaluateStateAt(suiteState, events, node.getStart());
          const apis = findUnmockedClockApis(node, activeState, nextShadows);
          if (apis.length > 0) {
            recordFinding(node, 'Assertion', apis);
          }
          return;
        }

        if (isCypressAssertionCall(node) && ts.isPropertyAccessExpression(node.expression)) {
          const activeState = evaluateStateAt(suiteState, events, node.getStart());
          const apiSet = new Set<ClockApiName>();
          for (const arg of node.arguments) {
            for (const api of findUnmockedClockApis(arg, activeState, nextShadows)) {
              apiSet.add(api);
            }
          }
          const receiver = unwrapParens(node.expression.expression);
          const isCyWrap =
            ts.isCallExpression(receiver) &&
            ts.isPropertyAccessExpression(receiver.expression) &&
            ts.isIdentifier(receiver.expression.expression) &&
            receiver.expression.expression.text === 'cy' &&
            receiver.expression.name.text === 'wrap';
          if (isCyWrap) {
            for (const arg of receiver.arguments) {
              for (const api of findUnmockedClockApis(arg, activeState, nextShadows)) {
                apiSet.add(api);
              }
            }
          }
          if (apiSet.size > 0) {
            recordFinding(node, 'Assertion', Array.from(apiSet));
          }
          if (!isCyWrap) {
            visitExpressions(node.expression.expression, nextShadows);
          }
          return;
        }
      }

      if (isComparisonExpression(node)) {
        const activeState = evaluateStateAt(suiteState, events, node.getStart());
        const apis = findUnmockedClockApis(node, activeState, nextShadows);
        if (apis.length > 0) {
          recordFinding(node, 'Comparison', apis);
        }
        return;
      }

      node.forEachChild((child) => visitExpressions(child, nextShadows));
    }

    visitExpressions(testBody, baseShadows);
  }

  function inspectScope(
    scopeRoot: ts.SourceFile | ts.Block,
    inheritedState: ClockMockState,
    inheritedHelpers: ReadonlyMap<string, ts.FunctionLikeDeclaration>,
    inheritedFakeVars: ReadonlySet<string>,
    inheritedShadows: ReadonlySet<string>,
  ): void {
    const localHelpers = collectLocalFunctions(scopeRoot.statements, inheritedHelpers);
    const scopeFakeVars = new Set(inheritedFakeVars);
    const scopeEvents = collectClockEvents(scopeRoot, localHelpers, scopeFakeVars, 'scope').sort(
      (a, b) => a.pos - b.pos,
    );
    const scopeState = cloneClockMockState(inheritedState);
    for (const ev of scopeEvents) {
      applyClockControlEffect(scopeState, ev.effect);
    }

    const scopeShadows = new Set(inheritedShadows);
    for (const stmt of scopeRoot.statements) {
      if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          collectBindingNames(decl.name, scopeShadows);
        }
      } else if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) && stmt.name) {
        scopeShadows.add(stmt.name.text);
      }
    }

    function visit(node: ts.Node): void {
      if (node !== scopeRoot && ts.isCallExpression(node) && !isCurriedCallPrefix(node)) {
        if (clockHookKindOf(node) !== null) return;
        if (isSuiteCall(node)) {
          const suiteBody = bodyOf(node);
          if (suiteBody && ts.isBlock(suiteBody)) {
            inspectScope(suiteBody, scopeState, localHelpers, scopeFakeVars, scopeShadows);
          }
          return;
        }
        if (isTestCall(node)) {
          inspectTest(node, scopeState, localHelpers, scopeFakeVars, scopeShadows);
          return;
        }
      }
      node.forEachChild(visit);
    }

    visit(scopeRoot);
  }

  inspectScope(context.source, emptyClockMockState(), new Map(), new Set(), new Set());
  return findings;
};

const TESTING_LIBRARY_WAIT_HELPERS = new Set(['waitFor', 'waitForElementToBeRemoved']);
const TESTING_LIBRARY_ASYNC_QUERY_REGEX =
  /^find(?:All)?By(?:Text|Role|LabelText|PlaceholderText|AltText|Title|DisplayValue|TestId)$/;

function testingLibraryWaitHelperName(expr: ts.Expression): string | null {
  const unwrapped = unwrapParens(expr);
  if (ts.isIdentifier(unwrapped) && TESTING_LIBRARY_WAIT_HELPERS.has(unwrapped.text)) {
    return unwrapped.text;
  }
  if (
    ts.isPropertyAccessExpression(unwrapped) &&
    TESTING_LIBRARY_WAIT_HELPERS.has(unwrapped.name.text)
  ) {
    return unwrapped.name.text;
  }
  return null;
}

function testingLibraryAsyncQueryName(expr: ts.Expression): string | null {
  const unwrapped = unwrapParens(expr);
  if (!ts.isCallExpression(unwrapped)) return null;
  const callee = unwrapped.expression;
  if (ts.isIdentifier(callee) && TESTING_LIBRARY_ASYNC_QUERY_REGEX.test(callee.text)) {
    return callee.text;
  }
  if (
    ts.isPropertyAccessExpression(callee) &&
    TESTING_LIBRARY_ASYNC_QUERY_REGEX.test(callee.name.text)
  ) {
    return callee.name.text;
  }
  return null;
}

/**
 * Flags unawaited Testing Library async utilities (`waitFor`, `waitForElementToBeRemoved`)
 * and unawaited `findBy*` / `findAllBy*` queries passed directly into `expect(...)` without
 * `await` or `.resolves`/`.rejects`.
 */
export const unawaitedTestingLibraryAsync: Rule = (context) => {
  const findings: Finding[] = [];

  walk(context.source, (node) => {
    if (!isTestCall(node) || isCurriedCallPrefix(node)) return;
    const body = bodyOf(node);
    if (!body) return;

    walk(body, (inner) => {
      if (ts.isExpressionStatement(inner)) {
        const expr = unwrapParens(inner.expression);
        if (ts.isCallExpression(expr)) {
          const waitName = testingLibraryWaitHelperName(expr.expression);
          if (waitName !== null) {
            findings.push(
              finding(
                context,
                inner,
                'unawaited-testing-library-async',
                'P1',
                `${waitName}(...) called without await or return: the test completes before async retries finish.`,
                `Prefix with await (${waitName} returns a Promise) or return it from the test.`,
              ),
            );
          }
        }
        return;
      }

      if (ts.isCallExpression(inner) && ts.isPropertyAccessExpression(inner.expression)) {
        const matcher = inner.expression.name.text;
        if (matcher === 'resolves' || matcher === 'rejects') return;

        let current: ts.Expression = inner.expression.expression;
        let hasPromiseModifier = false;
        while (ts.isPropertyAccessExpression(current)) {
          const prop = current.name.text;
          if (prop === 'resolves' || prop === 'rejects') {
            hasPromiseModifier = true;
            break;
          }
          current = current.expression;
        }
        if (hasPromiseModifier) return;

        if (!ts.isCallExpression(current) || calleeName(current.expression) !== 'expect') return;
        const subject = current.arguments[0];
        if (!subject) return;

        const unwrappedSubject = unwrapParens(subject);
        if (ts.isAwaitExpression(unwrappedSubject)) return;

        const queryName = testingLibraryAsyncQueryName(unwrappedSubject);
        if (queryName !== null) {
          findings.push(
            finding(
              context,
              current,
              'unawaited-testing-library-async',
              'P1',
              `expect(${queryName}(...)) receives an unawaited Promise instead of a resolved DOM element.`,
              `Await the query (expect(await ${queryName}(...))) or chain .resolves/.rejects.`,
            ),
          );
        }
      }
    });
  });

  return findings;
};

const THROW_MATCHERS = new Set(['toThrow', 'toThrowError']);
const ASSERT_THROW_METHODS = new Set(['throws', 'rejects']);

interface ParsedBroadErrorAssertion {
  readonly label: string;
  readonly isAssert: boolean;
}

function isAssertReceiver(expr: ts.Expression): boolean {
  const unwrapped = unwrapParens(expr);
  if (ts.isIdentifier(unwrapped)) {
    return unwrapped.text === 'assert';
  }
  return (
    ts.isPropertyAccessExpression(unwrapped) &&
    ts.isIdentifier(unwrapped.expression) &&
    unwrapped.expression.text === 'assert' &&
    unwrapped.name.text === 'strict'
  );
}

function parseBroadErrorAssertion(node: ts.CallExpression): ParsedBroadErrorAssertion | null {
  if (!ts.isPropertyAccessExpression(node.expression)) return null;

  const method = node.expression.name.text;
  const receiver = node.expression.expression;

  if (ASSERT_THROW_METHODS.has(method) && isAssertReceiver(receiver)) {
    if (node.arguments.length !== 1) return null;
    const prefix = ts.isPropertyAccessExpression(unwrapParens(receiver)) ? 'assert.strict' : 'assert';
    return {
      label: `${prefix}.${method}(...)`,
      isAssert: true,
    };
  }

  if (!THROW_MATCHERS.has(method) || node.arguments.length !== 0) return null;

  let current: ts.Expression = receiver;
  let hasNot = false;
  let hasRejects = false;

  while (ts.isPropertyAccessExpression(current)) {
    const modifier = current.name.text;
    if (modifier === 'not') {
      hasNot = true;
    } else if (modifier === 'rejects') {
      hasRejects = true;
    } else {
      return null;
    }
    current = current.expression;
  }

  if (hasNot) return null;
  if (!ts.isCallExpression(current) || calleeName(current.expression) !== 'expect') {
    return null;
  }

  const label = hasRejects ? `expect(...).rejects.${method}()` : `expect(...).${method}()`;
  return { label, isAssert: false };
}

/**
 * Flags overly broad error assertions (`expect(...).toThrow()`,
 * `expect(...).toThrowError()`, `expect(...).rejects.toThrow()`,
 * `expect(...).rejects.toThrowError()`, `assert.throws(fn)`, `assert.rejects(p)`)
 * that do not constrain the expected error class, message, or pattern.
 */
export const broadErrorAssertion: Rule = (context) => {
  const findings: Finding[] = [];

  walk(context.source, (node) => {
    if (!ts.isCallExpression(node)) return;

    const parsed = parseBroadErrorAssertion(node);
    if (!parsed) return;

    const message = parsed.isAssert
      ? `Broad error assertion: ${parsed.label} without an error matcher accepts any thrown error or rejection.`
      : `Broad error assertion: ${parsed.label} with no arguments matches any error, including unexpected TypeError/ReferenceError.`;

    const hint = parsed.isAssert
      ? 'Pass a second argument specifying the expected error class, RegExp, object, or validator predicate (e.g. assert.throws(fn, /expected/)).'
      : 'Pass an expected error class, message string, or RegExp (e.g. .toThrow(MyError) or .toThrow(/expected message/)).';

    findings.push(finding(context, node, 'broad-error-assertion', 'P2', message, hint));
  });

  return findings;
};

function isStaticExpectUtilityCall(node: ts.CallExpression): boolean {
  let current: ts.Expression = node.expression;
  if (!ts.isPropertyAccessExpression(current)) return false;

  const terminal = current.name.text;
  while (ts.isPropertyAccessExpression(current)) {
    current = current.expression;
  }

  if (!ts.isIdentifier(current) || current.text !== 'expect') {
    return false;
  }

  // Only expect.unreachable() / expect.fail() act as assertions; expect.any(),
  // expect.objectContaining(), expect.assertions(), expect.extend(), etc. do not.
  return terminal !== 'unreachable' && terminal !== 'fail';
}

function isRealAssertionCall(
  node: ts.CallExpression,
  assertionHelpers?: ReadonlySet<string>,
): boolean {
  if (isAssertionPlanCall(node) || isStaticExpectUtilityCall(node)) {
    return false;
  }
  return isBareAssertCall(node) || isOuterAssertionCallNode(node, assertionHelpers);
}

function isNonEmptyArrayLiteral(expr: ts.Expression): boolean {
  const unwrapped = unwrapTypeAndParens(expr);
  if (!ts.isArrayLiteralExpression(unwrapped)) return false;
  return unwrapped.elements.some((el) => !ts.isSpreadElement(el));
}

function isNonEmptyObjectLiteral(expr: ts.Expression): boolean {
  const unwrapped = unwrapTypeAndParens(expr);
  if (!ts.isObjectLiteralExpression(unwrapped)) return false;
  return unwrapped.properties.some((prop) => !ts.isSpreadAssignment(prop));
}

const OBJECT_ITERABLE_HELPERS = new Set(['keys', 'values', 'entries']);

function isGuaranteedNonEmptyIterable(expr: ts.Expression): boolean {
  const unwrapped = unwrapTypeAndParens(expr);
  if (isNonEmptyArrayLiteral(unwrapped)) return true;

  if (
    ts.isCallExpression(unwrapped) &&
    ts.isPropertyAccessExpression(unwrapped.expression) &&
    ts.isIdentifier(unwrapped.expression.expression) &&
    unwrapped.expression.expression.text === 'Object' &&
    OBJECT_ITERABLE_HELPERS.has(unwrapped.expression.name.text) &&
    unwrapped.arguments[0] !== undefined
  ) {
    const arg = unwrapped.arguments[0];
    return isNonEmptyObjectLiteral(arg) || isNonEmptyArrayLiteral(arg);
  }

  if (
    ts.isNewExpression(unwrapped) &&
    ts.isIdentifier(unwrapped.expression) &&
    (unwrapped.expression.text === 'Set' || unwrapped.expression.text === 'Map') &&
    unwrapped.arguments?.[0] !== undefined
  ) {
    return isNonEmptyArrayLiteral(unwrapped.arguments[0]);
  }

  return false;
}

function isGuaranteedNonEmptyForInTarget(expr: ts.Expression): boolean {
  const unwrapped = unwrapTypeAndParens(expr);
  return isNonEmptyObjectLiteral(unwrapped) || isNonEmptyArrayLiteral(unwrapped);
}

function parseNumericLiteralValue(expr: ts.Expression): number | null {
  const unwrapped = unwrapParens(expr);
  if (ts.isNumericLiteral(unwrapped)) {
    const num = Number(unwrapped.text);
    return Number.isFinite(num) ? num : null;
  }
  if (
    ts.isPrefixUnaryExpression(unwrapped) &&
    unwrapped.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(unwrapped.operand)
  ) {
    const num = -Number(unwrapped.operand.text);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

function isGuaranteedNonEmptyForStatement(node: ts.ForStatement): boolean {
  if (!node.condition) return true;
  if (!node.initializer || !ts.isVariableDeclarationList(node.initializer)) return false;
  if (node.initializer.declarations.length !== 1) return false;

  const decl = node.initializer.declarations[0];
  if (!decl || !ts.isIdentifier(decl.name) || !decl.initializer) return false;

  const initValue = parseNumericLiteralValue(decl.initializer);
  if (initValue === null) return false;

  const cond = unwrapParens(node.condition);
  if (!ts.isBinaryExpression(cond)) return false;

  const left = unwrapParens(cond.left);
  const right = unwrapParens(cond.right);
  if (!ts.isIdentifier(left) || left.text !== decl.name.text) return false;

  const limitValue = parseNumericLiteralValue(right);
  if (limitValue === null) return false;

  switch (cond.operatorToken.kind) {
    case ts.SyntaxKind.LessThanToken:
      return initValue < limitValue;
    case ts.SyntaxKind.LessThanEqualsToken:
      return initValue <= limitValue;
    case ts.SyntaxKind.GreaterThanToken:
      return initValue > limitValue;
    case ts.SyntaxKind.GreaterThanEqualsToken:
      return initValue >= limitValue;
    case ts.SyntaxKind.ExclamationEqualsToken:
    case ts.SyntaxKind.ExclamationEqualsEqualsToken:
      return initValue !== limitValue;
    default:
      return false;
  }
}

function isLengthOrSizeAccess(expr: ts.Expression): boolean {
  const unwrapped = unwrapTypeAndParens(expr);
  return (
    ts.isPropertyAccessExpression(unwrapped) &&
    (unwrapped.name.text === 'length' || unwrapped.name.text === 'size')
  );
}

function isEmptyCollectionCondition(expr: ts.Expression): boolean {
  const unwrapped = unwrapParens(expr);

  if (
    ts.isPrefixUnaryExpression(unwrapped) &&
    unwrapped.operator === ts.SyntaxKind.ExclamationToken
  ) {
    return isLengthOrSizeAccess(unwrapped.operand);
  }

  if (ts.isBinaryExpression(unwrapped)) {
    const op = unwrapped.operatorToken.kind;
    if (
      op === ts.SyntaxKind.BarBarToken ||
      op === ts.SyntaxKind.AmpersandAmpersandToken
    ) {
      return (
        isEmptyCollectionCondition(unwrapped.left) ||
        isEmptyCollectionCondition(unwrapped.right)
      );
    }

    const leftVal = parseNumericLiteralValue(unwrapped.left);
    const rightVal = parseNumericLiteralValue(unwrapped.right);

    if (isLengthOrSizeAccess(unwrapped.left) && rightVal !== null) {
      if (
        (op === ts.SyntaxKind.EqualsEqualsEqualsToken ||
          op === ts.SyntaxKind.EqualsEqualsToken ||
          op === ts.SyntaxKind.LessThanEqualsToken) &&
        rightVal === 0
      ) {
        return true;
      }
      if (op === ts.SyntaxKind.LessThanToken && rightVal >= 1) {
        return true;
      }
    }

    if (isLengthOrSizeAccess(unwrapped.right) && leftVal !== null) {
      if (
        (op === ts.SyntaxKind.EqualsEqualsEqualsToken ||
          op === ts.SyntaxKind.EqualsEqualsToken ||
          op === ts.SyntaxKind.GreaterThanEqualsToken) &&
        leftVal === 0
      ) {
        return true;
      }
      if (op === ts.SyntaxKind.GreaterThanToken && leftVal >= 1) {
        return true;
      }
    }
  }

  return false;
}

function isNonEmptyCollectionCondition(expr: ts.Expression): boolean {
  const unwrapped = unwrapParens(expr);
  if (isLengthOrSizeAccess(unwrapped)) return true;

  if (ts.isBinaryExpression(unwrapped)) {
    const op = unwrapped.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) {
      return (
        isNonEmptyCollectionCondition(unwrapped.left) ||
        isNonEmptyCollectionCondition(unwrapped.right)
      );
    }

    const leftVal = parseNumericLiteralValue(unwrapped.left);
    const rightVal = parseNumericLiteralValue(unwrapped.right);

    if (isLengthOrSizeAccess(unwrapped.left) && rightVal !== null) {
      if (
        (op === ts.SyntaxKind.GreaterThanToken ||
          op === ts.SyntaxKind.ExclamationEqualsToken ||
          op === ts.SyntaxKind.ExclamationEqualsEqualsToken) &&
        rightVal === 0
      ) {
        return true;
      }
      if (op === ts.SyntaxKind.GreaterThanEqualsToken && rightVal >= 1) {
        return true;
      }
    }

    if (isLengthOrSizeAccess(unwrapped.right) && leftVal !== null) {
      if (
        (op === ts.SyntaxKind.LessThanToken ||
          op === ts.SyntaxKind.ExclamationEqualsToken ||
          op === ts.SyntaxKind.ExclamationEqualsEqualsToken) &&
        leftVal === 0
      ) {
        return true;
      }
      if (op === ts.SyntaxKind.LessThanEqualsToken && leftVal >= 1) {
        return true;
      }
    }
  }

  return false;
}

function isLoopIteratorCall(
  node: ts.CallExpression,
): { method: 'forEach' | 'map'; receiver: ts.Expression; callback: ts.ArrowFunction | ts.FunctionExpression } | null {
  if (!ts.isPropertyAccessExpression(node.expression)) return null;
  const method = node.expression.name.text;
  if (method !== 'forEach' && method !== 'map') return null;

  const firstArg = node.arguments[0];
  if (!firstArg || (!ts.isArrowFunction(firstArg) && !ts.isFunctionExpression(firstArg))) {
    return null;
  }

  return {
    method,
    receiver: node.expression.expression,
    callback: firstArg,
  };
}

function hasNonEmptyThrowGuardOutsideLoops(body: ts.Node): boolean {
  let guarded = false;

  function visit(node: ts.Node): void {
    if (guarded) return;
    if (node !== body) {
      if (ts.isCallExpression(node) && (isTestCall(node) || isSuiteCall(node))) return;
      if (isFunctionWithBody(node)) return;
      if (
        ts.isForStatement(node) ||
        ts.isForOfStatement(node) ||
        ts.isForInStatement(node) ||
        ts.isWhileStatement(node)
      ) {
        return;
      }
      if (ts.isCallExpression(node) && isLoopIteratorCall(node) !== null) {
        return;
      }
    }

    if (ts.isIfStatement(node)) {
      if (
        isEmptyCollectionCondition(node.expression) &&
        hasFailureGuard(node.thenStatement)
      ) {
        guarded = true;
        return;
      }
      if (
        node.elseStatement &&
        isNonEmptyCollectionCondition(node.expression) &&
        hasFailureGuard(node.elseStatement)
      ) {
        guarded = true;
        return;
      }
    }

    node.forEachChild(visit);
  }

  visit(body);
  return guarded;
}

/**
 * Flags tests where every assertion executes exclusively inside a loop
 * (`for`, `for...of`, `for...in`, `while`, `.forEach()`, `.map()`) without any
 * non-empty guard outside the loop (`expect.assertions()`, `expect.hasAssertions()`,
 * a non-loop assertion, `if (...length === 0) throw`, or a non-empty inline literal).
 *
 * When the iterated collection is empty at runtime, zero assertions execute and
 * the test passes green silently.
 */
export const unverifiedLoopAssertion: Rule = (context) => {
  const findings: Finding[] = [];

  walk(context.source, (node) => {
    if (!isTestCall(node) || isCurriedCallPrefix(node)) return;
    const body = bodyOf(node);
    if (!body) return;

    if (hasAssertionPlanGuard(body)) return;
    if (hasNonEmptyThrowGuardOutsideLoops(body)) return;

    const state: {
      totalAssertions: number;
      hasOutsideAssertion: boolean;
      firstUnverifiedLoop: { node: ts.Node; label: string } | null;
    } = {
      totalAssertions: 0,
      hasOutsideAssertion: false,
      firstUnverifiedLoop: null,
    };

    function visit(
      current: ts.Node,
      enclosingUnverifiedLoop: { node: ts.Node; label: string } | null,
    ): void {
      if (state.hasOutsideAssertion) return;

      if (current !== body && ts.isCallExpression(current) && !isCurriedCallPrefix(current)) {
        if (isTestCall(current) || isSuiteCall(current)) return;
      }

      if (ts.isCallExpression(current)) {
        if (isRealAssertionCall(current, context.assertionHelpers)) {
          state.totalAssertions += 1;
          if (enclosingUnverifiedLoop === null) {
            state.hasOutsideAssertion = true;
          } else {
            state.firstUnverifiedLoop ??= enclosingUnverifiedLoop;
          }
          return;
        }

        const iterCall = isLoopIteratorCall(current);
        if (iterCall !== null) {
          visit(iterCall.receiver, enclosingUnverifiedLoop);
          for (let i = 1; i < current.arguments.length; i += 1) {
            const extraArg = current.arguments[i];
            if (extraArg) visit(extraArg, enclosingUnverifiedLoop);
          }
          const isSafe = isGuaranteedNonEmptyIterable(iterCall.receiver);
          const nextLoop =
            enclosingUnverifiedLoop ??
            (isSafe ? null : { node: current, label: `.${iterCall.method}()` });
          visit(iterCall.callback.body, nextLoop);
          return;
        }
      }

      if (ts.isForStatement(current)) {
        if (current.initializer) visit(current.initializer, enclosingUnverifiedLoop);
        if (current.condition) visit(current.condition, enclosingUnverifiedLoop);
        if (current.incrementor) visit(current.incrementor, enclosingUnverifiedLoop);
        const isSafe = isGuaranteedNonEmptyForStatement(current);
        const nextLoop =
          enclosingUnverifiedLoop ?? (isSafe ? null : { node: current, label: 'for loop' });
        visit(current.statement, nextLoop);
        return;
      }

      if (ts.isForOfStatement(current)) {
        visit(current.expression, enclosingUnverifiedLoop);
        const isSafe = isGuaranteedNonEmptyIterable(current.expression);
        const nextLoop =
          enclosingUnverifiedLoop ?? (isSafe ? null : { node: current, label: 'for...of loop' });
        visit(current.statement, nextLoop);
        return;
      }

      if (ts.isForInStatement(current)) {
        visit(current.expression, enclosingUnverifiedLoop);
        const isSafe = isGuaranteedNonEmptyForInTarget(current.expression);
        const nextLoop =
          enclosingUnverifiedLoop ?? (isSafe ? null : { node: current, label: 'for...in loop' });
        visit(current.statement, nextLoop);
        return;
      }

      if (ts.isWhileStatement(current)) {
        visit(current.expression, enclosingUnverifiedLoop);
        const isSafe = unwrapParens(current.expression).kind === ts.SyntaxKind.TrueKeyword;
        const nextLoop =
          enclosingUnverifiedLoop ?? (isSafe ? null : { node: current, label: 'while loop' });
        visit(current.statement, nextLoop);
        return;
      }

      current.forEachChild((child) => visit(child, enclosingUnverifiedLoop));
    }

    visit(body, null);

    if (
      state.totalAssertions > 0 &&
      !state.hasOutsideAssertion &&
      state.firstUnverifiedLoop !== null
    ) {
      findings.push(
        finding(
          context,
          state.firstUnverifiedLoop.node,
          'unverified-loop-assertion',
          'P2',
          `All assertions in test "${titleOf(node)}" run inside ${state.firstUnverifiedLoop.label} without a non-empty guard or assertion plan.`,
          'Assert that the collection is non-empty before the loop (e.g. expect(items.length).toBeGreaterThan(0)), guard with if (items.length === 0) throw, or declare expect.hasAssertions() / expect.assertions(n).',
        ),
      );
    }
  });

  return findings;
};

type SpyFramework = 'jest' | 'vi';

interface SpyCreationSite {
  readonly node: ts.CallExpression;
  readonly framework: SpyFramework;
  readonly callLabel: string;
  readonly assignedName: string | null;
  readonly autoDisposed: boolean;
  readonly inlineRestored: boolean;
}

function parseFrameworkSpyOnCall(node: ts.CallExpression): SpyFramework | null {
  const callee = unwrapParens(node.expression);
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'spyOn') {
    return null;
  }
  const receiver = unwrapParens(callee.expression);
  if (!ts.isIdentifier(receiver)) return null;
  if (receiver.text === 'jest' || receiver.text === 'vi') {
    return receiver.text;
  }
  return null;
}

function isRestoreAllMocksExpression(expr: ts.Expression): boolean {
  const unwrapped = unwrapParens(expr);
  if (!ts.isPropertyAccessExpression(unwrapped) || unwrapped.name.text !== 'restoreAllMocks') {
    return false;
  }
  const receiver = unwrapParens(unwrapped.expression);
  return ts.isIdentifier(receiver) && (receiver.text === 'jest' || receiver.text === 'vi');
}

function isInlineSpyOnChain(expr: ts.Expression): boolean {
  let current: ts.Expression = unwrapTypeAndParens(expr);
  while (ts.isCallExpression(current)) {
    if (parseFrameworkSpyOnCall(current) !== null) {
      return true;
    }
    const callee = unwrapParens(current.expression);
    if (ts.isPropertyAccessExpression(callee)) {
      current = unwrapTypeAndParens(callee.expression);
      continue;
    }
    break;
  }
  return false;
}

function formatSpyCallLabel(
  node: ts.CallExpression,
  framework: SpyFramework,
  source: ts.SourceFile,
): string {
  const objArg = node.arguments[0];
  const methodArg = node.arguments[1];
  if (objArg && methodArg && ts.isStringLiteralLike(methodArg)) {
    const objText = objArg.getText(source).replace(/\s+/g, ' ').trim();
    if (objText.length > 0 && objText.length <= 40) {
      return `${framework}.spyOn(${objText}, '${methodArg.text}')`;
    }
  }
  return `${framework}.spyOn(...)`;
}

function inspectSpyChainContext(spyCall: ts.CallExpression): {
  assignedName: string | null;
  autoDisposed: boolean;
  inlineRestored: boolean;
} {
  let current: ts.Node = spyCall;
  let inlineRestored = false;

  while (current.parent) {
    const parent = current.parent;
    if (
      (ts.isParenthesizedExpression(parent) ||
        ts.isAsExpression(parent) ||
        ts.isTypeAssertionExpression(parent) ||
        ts.isSatisfiesExpression(parent) ||
        ts.isNonNullExpression(parent)) &&
      parent.expression === current
    ) {
      current = parent;
      continue;
    }

    if (
      ts.isPropertyAccessExpression(parent) &&
      parent.expression === current &&
      parent.parent &&
      ts.isCallExpression(parent.parent) &&
      parent.parent.expression === parent
    ) {
      if (parent.name.text === 'mockRestore') {
        inlineRestored = true;
      }
      current = parent.parent;
      continue;
    }

    break;
  }

  let assignedName: string | null = null;
  let autoDisposed = false;
  const container = current.parent;

  if (
    container &&
    ts.isVariableDeclaration(container) &&
    container.initializer === current &&
    ts.isIdentifier(container.name)
  ) {
    assignedName = container.name.text;
    const declList = container.parent;
    if (declList && ts.isVariableDeclarationList(declList)) {
      const scopeFlags = declList.flags & ts.NodeFlags.BlockScoped;
      if (scopeFlags === ts.NodeFlags.Using || scopeFlags === ts.NodeFlags.AwaitUsing) {
        autoDisposed = true;
      }
    }
  } else if (
    container &&
    ts.isBinaryExpression(container) &&
    container.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    container.right === current
  ) {
    const lhs = unwrapParens(container.left);
    if (ts.isIdentifier(lhs)) {
      assignedName = lhs.text;
    }
  }

  return { assignedName, autoDisposed, inlineRestored };
}

/**
 * Flags `jest.spyOn(...)` and `vi.spyOn(...)` calls when the test file never restores
 * spies via `.mockRestore()` or `jest.restoreAllMocks()` / `vi.restoreAllMocks()`.
 *
 * Unrestored spies mutate shared objects, globals, and prototypes across tests,
 * leaking mocked return values or implementations into unrelated test cases.
 */
export const spyNotRestored: Rule = (context) => {
  const spySites: SpyCreationSite[] = [];
  const mockRestoreIdentifiers = new Set<string>();
  let hasGlobalRestore = false;
  let hasGenericMockRestore = false;

  walk(context.source, (node) => {
    if (!ts.isCallExpression(node)) return;

    if (isRestoreAllMocksExpression(node.expression)) {
      hasGlobalRestore = true;
      return;
    }

    if (
      calleeName(node.expression) !== 'expect' &&
      !isExpectOrAssertOuterCall(node) &&
      node.arguments.some((arg) => isRestoreAllMocksExpression(arg))
    ) {
      hasGlobalRestore = true;
      return;
    }

    const callee = unwrapParens(node.expression);
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'mockRestore') {
      const receiver = unwrapTypeAndParens(callee.expression);
      if (ts.isIdentifier(receiver)) {
        mockRestoreIdentifiers.add(receiver.text);
      } else if (!isInlineSpyOnChain(receiver)) {
        hasGenericMockRestore = true;
      }
      return;
    }

    const framework = parseFrameworkSpyOnCall(node);
    if (framework !== null) {
      const { assignedName, autoDisposed, inlineRestored } = inspectSpyChainContext(node);
      spySites.push({
        node,
        framework,
        callLabel: formatSpyCallLabel(node, framework, context.source),
        assignedName,
        autoDisposed,
        inlineRestored,
      });
    }
  });

  if (spySites.length === 0 || hasGlobalRestore) {
    return [];
  }

  const assignedSpyNames = new Set<string>();
  for (const site of spySites) {
    if (site.assignedName !== null) {
      assignedSpyNames.add(site.assignedName);
    }
  }

  if (!hasGenericMockRestore) {
    for (const target of mockRestoreIdentifiers) {
      if (!assignedSpyNames.has(target)) {
        hasGenericMockRestore = true;
        break;
      }
    }
  }

  if (hasGenericMockRestore) {
    return [];
  }

  const findings: Finding[] = [];
  for (const site of spySites) {
    if (site.autoDisposed || site.inlineRestored) continue;
    if (site.assignedName !== null && mockRestoreIdentifiers.has(site.assignedName)) {
      continue;
    }

    const restoreSuggestion =
      site.assignedName !== null ? `${site.assignedName}.mockRestore()` : '.mockRestore()';

    findings.push(
      finding(
        context,
        site.node,
        'spy-not-restored',
        'P2',
        `Spy created via ${site.callLabel} is never restored and may leak mocked behavior across tests.`,
        `Restore the spy via ${restoreSuggestion} or add afterEach(() => { ${site.framework}.restoreAllMocks(); }) in this test file.`,
      ),
    );
  }

  return findings;
};

type GlobalMutationKind = 'env' | 'global' | 'chdir' | 'prototype';

interface GlobalMutationTarget {
  readonly kind: GlobalMutationKind;
  readonly targetKey: string | null;
  readonly rootGroup: string | null;
  readonly label: string;
}

interface CleanupCapabilities {
  cleanAllEnv: boolean;
  readonly cleanEnvKeys: Set<string>;
  cleanAllGlobals: boolean;
  readonly cleanGlobalPaths: Set<string>;
  cleanChdir: boolean;
  readonly cleanPrototypeOwners: Set<string>;
  readonly cleanPrototypeKeys: Set<string>;
}

interface SnapshotRegistry {
  readonly envWhole: Set<string>;
  readonly envKeys: Map<string, string>;
  readonly cwd: Set<string>;
  readonly globals: Map<string, string>;
  readonly prototypes: Map<string, { readonly owner: string; readonly prop: string | null }>;
}

const GLOBAL_ENV_HOSTS = new Set(['globalThis', 'global', 'window']);
const ENV_SETUP_HOOKS = new Set(['beforeEach', 'beforeAll', 'before']);
const ENV_CLEANUP_HOOKS = new Set(['afterEach', 'afterAll', 'after']);
const BUILTIN_PROTOTYPE_OWNERS = new Set([
  'Object',
  'Function',
  'Boolean',
  'Symbol',
  'Error',
  'AggregateError',
  'EvalError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'TypeError',
  'URIError',
  'Number',
  'BigInt',
  'Date',
  'String',
  'RegExp',
  'Array',
  'Int8Array',
  'Uint8Array',
  'Uint8ClampedArray',
  'Int16Array',
  'Uint16Array',
  'Int32Array',
  'Uint32Array',
  'Float32Array',
  'Float64Array',
  'BigInt64Array',
  'BigUint64Array',
  'Map',
  'Set',
  'WeakMap',
  'WeakSet',
  'ArrayBuffer',
  'SharedArrayBuffer',
  'DataView',
  'Promise',
  'Generator',
  'GeneratorFunction',
  'AsyncFunction',
  'Proxy',
  'FinalizationRegistry',
  'WeakRef',
  'Iterator',
  'AsyncIterator',
  'Buffer',
  'EventEmitter',
  'URL',
  'URLSearchParams',
  'TextEncoder',
  'TextDecoder',
  'ReadableStream',
  'WritableStream',
  'TransformStream',
  'AbortController',
  'AbortSignal',
  'Headers',
  'Request',
  'Response',
  'FormData',
  'Blob',
  'File',
  'MessageChannel',
  'MessagePort',
  'BroadcastChannel',
  'Crypto',
  'SubtleCrypto',
  'Performance',
  'Console',
  'Process',
  'Window',
  'Document',
  'Node',
  'Element',
  'HTMLElement',
  'SVGElement',
  'HTMLInputElement',
  'HTMLButtonElement',
  'HTMLFormElement',
  'HTMLAnchorElement',
  'HTMLCanvasElement',
  'HTMLMediaElement',
  'HTMLVideoElement',
  'HTMLAudioElement',
  'HTMLIFrameElement',
  'HTMLDialogElement',
  'ShadowRoot',
  'Range',
  'Selection',
  'Event',
  'CustomEvent',
  'EventTarget',
  'MouseEvent',
  'KeyboardEvent',
  'FocusEvent',
  'InputEvent',
  'ClipboardEvent',
  'Storage',
  'Location',
  'History',
  'Navigator',
  'Screen',
  'XMLHttpRequest',
  'WebSocket',
  'Worker',
  'FileReader',
  'IntersectionObserver',
  'ResizeObserver',
  'MutationObserver',
  'PerformanceObserver',
  'DOMParser',
  'AudioContext',
  'CanvasRenderingContext2D',
  'MediaQueryList',
  'Intl',
]);

function emptyCleanupCapabilities(): CleanupCapabilities {
  return {
    cleanAllEnv: false,
    cleanEnvKeys: new Set(),
    cleanAllGlobals: false,
    cleanGlobalPaths: new Set(),
    cleanChdir: false,
    cleanPrototypeOwners: new Set(),
    cleanPrototypeKeys: new Set(),
  };
}

function cloneCleanupCapabilities(caps: CleanupCapabilities): CleanupCapabilities {
  return {
    cleanAllEnv: caps.cleanAllEnv,
    cleanEnvKeys: new Set(caps.cleanEnvKeys),
    cleanAllGlobals: caps.cleanAllGlobals,
    cleanGlobalPaths: new Set(caps.cleanGlobalPaths),
    cleanChdir: caps.cleanChdir,
    cleanPrototypeOwners: new Set(caps.cleanPrototypeOwners),
    cleanPrototypeKeys: new Set(caps.cleanPrototypeKeys),
  };
}

function emptySnapshotRegistry(): SnapshotRegistry {
  return {
    envWhole: new Set(),
    envKeys: new Map(),
    cwd: new Set(),
    globals: new Map(),
    prototypes: new Map(),
  };
}

function cloneSnapshotRegistry(snapshots: SnapshotRegistry): SnapshotRegistry {
  return {
    envWhole: new Set(snapshots.envWhole),
    envKeys: new Map(snapshots.envKeys),
    cwd: new Set(snapshots.cwd),
    globals: new Map(snapshots.globals),
    prototypes: new Map(snapshots.prototypes),
  };
}

function globalEnvHookKindOf(call: ts.CallExpression): 'setup' | 'cleanup' | null {
  const callee = unwrapParens(call.expression);
  let hookName: string | null = null;
  if (ts.isIdentifier(callee)) {
    hookName = callee.text;
  } else if (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    (callee.expression.text === 'test' || callee.expression.text === 'it')
  ) {
    hookName = callee.name.text;
  }
  if (hookName === null) return null;
  if (ENV_SETUP_HOOKS.has(hookName)) return 'setup';
  if (ENV_CLEANUP_HOOKS.has(hookName)) return 'cleanup';
  return null;
}

function staticMemberKey(prop: ts.PropertyName | ts.Expression | undefined): string | null {
  if (!prop) return null;
  if (ts.isIdentifier(prop) || ts.isPrivateIdentifier(prop)) return prop.text;
  if (ts.isStringLiteralLike(prop) || ts.isNumericLiteral(prop)) return prop.text;
  return null;
}

function isProcessRoot(expr: ts.Expression, shadowed: ReadonlySet<string>): boolean {
  const unwrapped = unwrapTypeAndParens(expr);
  if (ts.isIdentifier(unwrapped)) {
    return unwrapped.text === 'process' && !shadowed.has('process');
  }
  if (ts.isPropertyAccessExpression(unwrapped) && unwrapped.name.text === 'process') {
    const host = unwrapTypeAndParens(unwrapped.expression);
    return ts.isIdentifier(host) && GLOBAL_ENV_HOSTS.has(host.text) && !shadowed.has(host.text);
  }
  if (
    ts.isElementAccessExpression(unwrapped) &&
    unwrapped.argumentExpression &&
    ts.isStringLiteralLike(unwrapped.argumentExpression) &&
    unwrapped.argumentExpression.text === 'process'
  ) {
    const host = unwrapTypeAndParens(unwrapped.expression);
    return ts.isIdentifier(host) && GLOBAL_ENV_HOSTS.has(host.text) && !shadowed.has(host.text);
  }
  return false;
}

function isProcessEnvExpr(expr: ts.Expression, shadowed: ReadonlySet<string>): boolean {
  const unwrapped = unwrapTypeAndParens(expr);
  if (ts.isPropertyAccessExpression(unwrapped) && unwrapped.name.text === 'env') {
    return isProcessRoot(unwrapped.expression, shadowed);
  }
  if (
    ts.isElementAccessExpression(unwrapped) &&
    unwrapped.argumentExpression &&
    ts.isStringLiteralLike(unwrapped.argumentExpression) &&
    unwrapped.argumentExpression.text === 'env'
  ) {
    return isProcessRoot(unwrapped.expression, shadowed);
  }
  return false;
}

function isProcessCwdCall(expr: ts.Expression, shadowed: ReadonlySet<string>): boolean {
  const unwrapped = unwrapTypeAndParens(expr);
  if (!ts.isCallExpression(unwrapped)) return false;
  const callee = unwrapTypeAndParens(unwrapped.expression);
  return (
    ts.isPropertyAccessExpression(callee) &&
    callee.name.text === 'cwd' &&
    isProcessRoot(callee.expression, shadowed)
  );
}

function resolveBuiltinPrototypeOwner(expr: ts.Expression, shadowed: ReadonlySet<string>): string | null {
  const unwrapped = unwrapTypeAndParens(expr);
  let baseExpr: ts.Expression | null = null;
  if (ts.isPropertyAccessExpression(unwrapped) && unwrapped.name.text === 'prototype') {
    baseExpr = unwrapped.expression;
  } else if (
    ts.isElementAccessExpression(unwrapped) &&
    unwrapped.argumentExpression &&
    ts.isStringLiteralLike(unwrapped.argumentExpression) &&
    unwrapped.argumentExpression.text === 'prototype'
  ) {
    baseExpr = unwrapped.expression;
  }
  if (!baseExpr) return null;

  const owner = unwrapTypeAndParens(baseExpr);
  if (ts.isIdentifier(owner)) {
    return BUILTIN_PROTOTYPE_OWNERS.has(owner.text) && !shadowed.has(owner.text)
      ? owner.text
      : null;
  }
  if (ts.isPropertyAccessExpression(owner)) {
    const parent = unwrapTypeAndParens(owner.expression);
    if (ts.isIdentifier(parent) && !shadowed.has(parent.text)) {
      if (GLOBAL_ENV_HOSTS.has(parent.text) && BUILTIN_PROTOTYPE_OWNERS.has(owner.name.text)) {
        return owner.name.text;
      }
      if (BUILTIN_PROTOTYPE_OWNERS.has(parent.text)) {
        return `${parent.text}.${owner.name.text}`;
      }
    }
  }
  return null;
}

interface AccessChainStep {
  readonly node: ts.Expression;
  readonly key: string | null;
}

function parseAccessChain(
  expr: ts.Expression,
): { readonly root: ts.Expression; readonly steps: readonly AccessChainStep[] } | null {
  const steps: AccessChainStep[] = [];
  let current = unwrapTypeAndParens(expr);

  while (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) {
    if (ts.isPropertyAccessExpression(current)) {
      steps.push({ node: current, key: current.name.text });
      current = unwrapTypeAndParens(current.expression);
    } else {
      const arg = current.argumentExpression ? unwrapTypeAndParens(current.argumentExpression) : undefined;
      const key =
        arg && (ts.isStringLiteralLike(arg) || ts.isNumericLiteral(arg)) ? arg.text : null;
      steps.push({ node: current, key });
      current = unwrapTypeAndParens(current.expression);
    }
  }

  if (steps.length === 0) return null;
  steps.reverse();
  return { root: current, steps };
}

function classifyMutationTarget(
  expr: ts.Expression,
  shadowed: ReadonlySet<string>,
): GlobalMutationTarget | null {
  if (isProcessEnvExpr(expr, shadowed)) {
    return { kind: 'env', targetKey: null, rootGroup: null, label: 'process.env' };
  }

  const prototypeOwnerDirect = resolveBuiltinPrototypeOwner(expr, shadowed);
  if (prototypeOwnerDirect !== null) {
    return {
      kind: 'prototype',
      targetKey: null,
      rootGroup: prototypeOwnerDirect,
      label: `${prototypeOwnerDirect}.prototype`,
    };
  }

  const chain = parseAccessChain(expr);
  if (!chain) return null;

  for (let i = 0; i < chain.steps.length - 1; i += 1) {
    const step = chain.steps[i];
    if (!step) continue;

    if (isProcessEnvExpr(step.node, shadowed)) {
      const nextStep = chain.steps[i + 1];
      if (nextStep && nextStep.key !== null) {
        return {
          kind: 'env',
          targetKey: nextStep.key,
          rootGroup: null,
          label: `process.env.${nextStep.key}`,
        };
      }
      return { kind: 'env', targetKey: null, rootGroup: null, label: 'process.env[...]' };
    }

    const owner = resolveBuiltinPrototypeOwner(step.node, shadowed);
    if (owner !== null) {
      const nextStep = chain.steps[i + 1];
      if (nextStep && nextStep.key !== null) {
        return {
          kind: 'prototype',
          targetKey: `${owner}.${nextStep.key}`,
          rootGroup: owner,
          label: `${owner}.prototype.${nextStep.key}`,
        };
      }
      return {
        kind: 'prototype',
        targetKey: null,
        rootGroup: owner,
        label: `${owner}.prototype[...]`,
      };
    }
  }

  if (ts.isIdentifier(chain.root) && GLOBAL_ENV_HOSTS.has(chain.root.text) && !shadowed.has(chain.root.text)) {
    const staticSegments: string[] = [];
    for (const step of chain.steps) {
      if (step.key === null) break;
      staticSegments.push(step.key);
    }
    const allStatic = staticSegments.length === chain.steps.length;
    const formattedTail = chain.steps
      .map((s) => (s.key !== null ? `.${s.key}` : '[...]'))
      .join('');
    return {
      kind: 'global',
      targetKey: allStatic ? staticSegments.join('.') : null,
      rootGroup: staticSegments[0] ?? null,
      label: `${chain.root.text}${formattedTail}`,
    };
  }

  return null;
}

function classifyBaseContainerTarget(
  expr: ts.Expression | undefined,
  shadowed: ReadonlySet<string>,
): GlobalMutationTarget | null {
  if (!expr) return null;
  const unwrapped = unwrapTypeAndParens(expr);
  if (
    ts.isIdentifier(unwrapped) &&
    GLOBAL_ENV_HOSTS.has(unwrapped.text) &&
    !shadowed.has(unwrapped.text)
  ) {
    return { kind: 'global', targetKey: null, rootGroup: null, label: unwrapped.text };
  }
  return classifyMutationTarget(unwrapped, shadowed);
}

function buildPropertyTarget(
  base: GlobalMutationTarget,
  propName: string,
): GlobalMutationTarget {
  if (base.kind === 'env') {
    return {
      kind: 'env',
      targetKey: propName,
      rootGroup: null,
      label: `process.env.${propName}`,
    };
  }
  if (base.kind === 'prototype') {
    return {
      kind: 'prototype',
      targetKey: base.rootGroup ? `${base.rootGroup}.${propName}` : null,
      rootGroup: base.rootGroup,
      label: `${base.label}.${propName}`,
    };
  }
  const nextPath = base.targetKey ? `${base.targetKey}.${propName}` : propName;
  return {
    kind: 'global',
    targetKey: nextPath,
    rootGroup: base.rootGroup ?? propName,
    label: `${base.label}.${propName}`,
  };
}

function extractStaticObjectKeys(obj: ts.ObjectLiteralExpression): string[] | null {
  const keys: string[] = [];
  for (const prop of obj.properties) {
    if (ts.isSpreadAssignment(prop)) return null;
    if (
      ts.isPropertyAssignment(prop) ||
      ts.isMethodDeclaration(prop) ||
      ts.isGetAccessorDeclaration(prop) ||
      ts.isSetAccessorDeclaration(prop)
    ) {
      if (ts.isComputedPropertyName(prop.name)) {
        const inner = unwrapTypeAndParens(prop.name.expression);
        if (!ts.isStringLiteralLike(inner) && !ts.isNumericLiteral(inner)) return null;
        keys.push(inner.text);
      } else {
        const key = staticMemberKey(prop.name);
        if (key === null) return null;
        keys.push(key);
      }
    } else if (ts.isShorthandPropertyAssignment(prop)) {
      keys.push(prop.name.text);
    } else {
      return null;
    }
  }
  return keys;
}

function extractCallTargets(
  call: ts.CallExpression,
  shadowed: ReadonlySet<string>,
): GlobalMutationTarget[] {
  const callee = unwrapTypeAndParens(call.expression);
  if (!ts.isPropertyAccessExpression(callee)) return [];

  const method = callee.name.text;
  if (method === 'chdir' && isProcessRoot(callee.expression, shadowed)) {
    return [{ kind: 'chdir', targetKey: 'cwd', rootGroup: 'process', label: 'process.chdir(...)' }];
  }

  const receiver = unwrapTypeAndParens(callee.expression);
  if (!ts.isIdentifier(receiver) || shadowed.has(receiver.text)) return [];

  if (receiver.text === 'Object') {
    if (method === 'assign') {
      const base = classifyBaseContainerTarget(call.arguments[0], shadowed);
      if (!base) return [];
      const sources = call.arguments.slice(1);
      if (sources.length > 0 && sources.every((s) => ts.isObjectLiteralExpression(unwrapTypeAndParens(s)))) {
        const keys: string[] = [];
        let allStatic = true;
        for (const source of sources) {
          const obj = unwrapTypeAndParens(source);
          if (!ts.isObjectLiteralExpression(obj)) {
            allStatic = false;
            break;
          }
          const extracted = extractStaticObjectKeys(obj);
          if (!extracted) {
            allStatic = false;
            break;
          }
          keys.push(...extracted);
        }
        if (allStatic && keys.length > 0) {
          return keys.map((k) => buildPropertyTarget(base, k));
        }
      }
      return [base];
    }

    if (method === 'defineProperty') {
      const base = classifyBaseContainerTarget(call.arguments[0], shadowed);
      if (!base) return [];
      const propArg = call.arguments[1] ? unwrapTypeAndParens(call.arguments[1]) : undefined;
      if (propArg && ts.isStringLiteralLike(propArg)) {
        return [buildPropertyTarget(base, propArg.text)];
      }
      return [base];
    }

    if (method === 'defineProperties') {
      const base = classifyBaseContainerTarget(call.arguments[0], shadowed);
      if (!base) return [];
      const propsArg = call.arguments[1] ? unwrapTypeAndParens(call.arguments[1]) : undefined;
      if (propsArg && ts.isObjectLiteralExpression(propsArg)) {
        const keys = extractStaticObjectKeys(propsArg);
        if (keys && keys.length > 0) {
          return keys.map((k) => buildPropertyTarget(base, k));
        }
      }
      return [base];
    }

    if (method === 'setPrototypeOf') {
      const base = classifyBaseContainerTarget(call.arguments[0], shadowed);
      return base ? [base] : [];
    }
  }

  if (
    receiver.text === 'Reflect' &&
    (method === 'set' || method === 'deleteProperty' || method === 'defineProperty')
  ) {
    const base = classifyBaseContainerTarget(call.arguments[0], shadowed);
    if (!base) return [];
    const propArg = call.arguments[1] ? unwrapTypeAndParens(call.arguments[1]) : undefined;
    if (propArg && ts.isStringLiteralLike(propArg)) {
      return [buildPropertyTarget(base, propArg.text)];
    }
    return [base];
  }

  return [];
}

function isSpreadCloneOfEnv(expr: ts.Expression, shadowed: ReadonlySet<string>): boolean {
  const unwrapped = unwrapTypeAndParens(expr);
  if (!ts.isObjectLiteralExpression(unwrapped) || unwrapped.properties.length === 0) return false;
  return unwrapped.properties.every(
    (prop) => ts.isSpreadAssignment(prop) && isProcessEnvExpr(prop.expression, shadowed),
  );
}

function isObjectAssignCloneOfEnv(expr: ts.Expression, shadowed: ReadonlySet<string>): boolean {
  const unwrapped = unwrapTypeAndParens(expr);
  if (!ts.isCallExpression(unwrapped)) return false;
  const callee = unwrapTypeAndParens(unwrapped.expression);
  if (
    !ts.isPropertyAccessExpression(callee) ||
    callee.name.text !== 'assign' ||
    !ts.isIdentifier(callee.expression) ||
    callee.expression.text !== 'Object' ||
    unwrapped.arguments.length !== 2
  ) {
    return false;
  }
  const first = unwrapped.arguments[0] ? unwrapTypeAndParens(unwrapped.arguments[0]) : undefined;
  const second = unwrapped.arguments[1];
  return (
    Boolean(first && ts.isObjectLiteralExpression(first) && first.properties.length === 0) &&
    Boolean(second && isProcessEnvExpr(second, shadowed))
  );
}

function isStructuredCloneOfEnv(expr: ts.Expression, shadowed: ReadonlySet<string>): boolean {
  const unwrapped = unwrapTypeAndParens(expr);
  if (!ts.isCallExpression(unwrapped) || unwrapped.arguments.length !== 1) return false;
  const callee = unwrapTypeAndParens(unwrapped.expression);
  const arg = unwrapped.arguments[0];
  return (
    ts.isIdentifier(callee) &&
    callee.text === 'structuredClone' &&
    Boolean(arg && isProcessEnvExpr(arg, shadowed))
  );
}

function isOwnPropertyDescriptorCall(
  expr: ts.Expression,
  shadowed: ReadonlySet<string>,
): GlobalMutationTarget | null {
  const unwrapped = unwrapTypeAndParens(expr);
  if (!ts.isCallExpression(unwrapped) || unwrapped.arguments.length < 2) return null;
  const callee = unwrapTypeAndParens(unwrapped.expression);
  if (
    !ts.isPropertyAccessExpression(callee) ||
    callee.name.text !== 'getOwnPropertyDescriptor' ||
    !ts.isIdentifier(callee.expression) ||
    callee.expression.text !== 'Object'
  ) {
    return null;
  }
  const base = classifyBaseContainerTarget(unwrapped.arguments[0], shadowed);
  if (!base) return null;
  const propArg = unwrapped.arguments[1] ? unwrapTypeAndParens(unwrapped.arguments[1]) : undefined;
  if (propArg && ts.isStringLiteralLike(propArg)) {
    return buildPropertyTarget(base, propArg.text);
  }
  return base;
}

function recordSnapshotForIdentifier(
  varName: string,
  initExpr: ts.Expression,
  snapshots: SnapshotRegistry,
  shadowed: ReadonlySet<string>,
): void {
  const init = unwrapTypeAndParens(initExpr);

  if (
    isProcessEnvExpr(init, shadowed) ||
    isSpreadCloneOfEnv(init, shadowed) ||
    isObjectAssignCloneOfEnv(init, shadowed) ||
    isStructuredCloneOfEnv(init, shadowed)
  ) {
    snapshots.envWhole.add(varName);
    return;
  }

  if (isProcessCwdCall(init, shadowed)) {
    snapshots.cwd.add(varName);
    return;
  }

  const descriptorTarget = isOwnPropertyDescriptorCall(init, shadowed);
  if (descriptorTarget) {
    if (descriptorTarget.kind === 'env' && descriptorTarget.targetKey !== null) {
      snapshots.envKeys.set(varName, descriptorTarget.targetKey);
    } else if (descriptorTarget.kind === 'global' && descriptorTarget.targetKey !== null) {
      snapshots.globals.set(varName, descriptorTarget.targetKey);
    } else if (descriptorTarget.kind === 'prototype' && descriptorTarget.rootGroup !== null) {
      const prop = descriptorTarget.targetKey
        ? descriptorTarget.targetKey.slice(descriptorTarget.rootGroup.length + 1)
        : null;
      snapshots.prototypes.set(varName, { owner: descriptorTarget.rootGroup, prop });
    }
    return;
  }

  if (ts.isObjectLiteralExpression(init) && init.properties.length === 1) {
    const onlyProp = init.properties[0];
    if (onlyProp && ts.isSpreadAssignment(onlyProp)) {
      const spreadOwner = resolveBuiltinPrototypeOwner(onlyProp.expression, shadowed);
      if (spreadOwner !== null) {
        snapshots.prototypes.set(varName, { owner: spreadOwner, prop: null });
        return;
      }
    }
  }

  const target = classifyMutationTarget(init, shadowed);
  if (!target) return;

  if (target.kind === 'env' && target.targetKey !== null) {
    snapshots.envKeys.set(varName, target.targetKey);
  } else if (target.kind === 'global' && target.targetKey !== null) {
    snapshots.globals.set(varName, target.targetKey);
  } else if (target.kind === 'prototype' && target.rootGroup !== null) {
    const prop = target.targetKey ? target.targetKey.slice(target.rootGroup.length + 1) : null;
    snapshots.prototypes.set(varName, { owner: target.rootGroup, prop });
  }
}

function recordSnapshotsFromBinding(
  binding: ts.BindingName,
  initExpr: ts.Expression,
  snapshots: SnapshotRegistry,
  shadowed: ReadonlySet<string>,
): void {
  if (ts.isIdentifier(binding)) {
    recordSnapshotForIdentifier(binding.text, initExpr, snapshots, shadowed);
    return;
  }

  if (!ts.isObjectBindingPattern(binding)) return;
  const init = unwrapTypeAndParens(initExpr);

  if (isProcessEnvExpr(init, shadowed)) {
    for (const element of binding.elements) {
      if (!ts.isBindingElement(element) || !ts.isIdentifier(element.name)) continue;
      const sourceKey = element.propertyName
        ? staticMemberKey(element.propertyName)
        : element.name.text;
      if (sourceKey !== null) {
        snapshots.envKeys.set(element.name.text, sourceKey);
      }
    }
    return;
  }

  if (ts.isIdentifier(init) && GLOBAL_ENV_HOSTS.has(init.text) && !shadowed.has(init.text)) {
    for (const element of binding.elements) {
      if (!ts.isBindingElement(element) || !ts.isIdentifier(element.name)) continue;
      const sourceKey = element.propertyName
        ? staticMemberKey(element.propertyName)
        : element.name.text;
      if (sourceKey !== null) {
        snapshots.globals.set(element.name.text, sourceKey);
      }
    }
  }
}

function collectSnapshotsInNode(
  root: ts.Node,
  snapshots: SnapshotRegistry,
  shadowed: ReadonlySet<string>,
  descendIntoTestsAndCleanups: boolean,
): void {
  function visit(node: ts.Node, activeShadows: ReadonlySet<string>): void {
    if (node !== root && ts.isCallExpression(node) && !isCurriedCallPrefix(node)) {
      if (!descendIntoTestsAndCleanups) {
        const hookKind = globalEnvHookKindOf(node);
        if (hookKind === 'cleanup' || isSuiteCall(node) || isTestCall(node)) {
          return;
        }
      }
    }

    const localShadows = collectChildScopeShadows(node, false);
    const nextShadows =
      localShadows.size > 0 ? new Set([...activeShadows, ...localShadows]) : activeShadows;

    if (ts.isVariableDeclaration(node) && node.initializer) {
      recordSnapshotsFromBinding(node.name, node.initializer, snapshots, nextShadows);
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      const lhs = unwrapParens(node.left);
      if (ts.isIdentifier(lhs)) {
        recordSnapshotForIdentifier(lhs.text, node.right, snapshots, nextShadows);
      }
    }

    node.forEachChild((child) => visit(child, nextShadows));
  }

  visit(root, shadowed);
}

function isSpreadOfWholeEnvSnapshot(expr: ts.Expression, snapshots: SnapshotRegistry): boolean {
  const unwrapped = unwrapTypeAndParens(expr);
  if (!ts.isObjectLiteralExpression(unwrapped) || unwrapped.properties.length === 0) return false;
  return unwrapped.properties.every((prop) => {
    if (!ts.isSpreadAssignment(prop)) return false;
    const spreadExpr = unwrapTypeAndParens(prop.expression);
    return ts.isIdentifier(spreadExpr) && snapshots.envWhole.has(spreadExpr.text);
  });
}

function isSnapshotRestorationCall(
  call: ts.CallExpression,
  snapshots: SnapshotRegistry,
  shadowed: ReadonlySet<string>,
): boolean {
  const callee = unwrapTypeAndParens(call.expression);
  if (!ts.isPropertyAccessExpression(callee)) return false;
  const method = callee.name.text;

  if (method === 'chdir' && isProcessRoot(callee.expression, shadowed)) {
    const arg = call.arguments[0] ? unwrapTypeAndParens(call.arguments[0]) : undefined;
    return Boolean(arg && ts.isIdentifier(arg) && snapshots.cwd.has(arg.text));
  }

  const receiver = unwrapTypeAndParens(callee.expression);
  if (!ts.isIdentifier(receiver) || shadowed.has(receiver.text)) return false;

  if (receiver.text === 'Object' && method === 'assign') {
    const target = call.arguments[0];
    const source = call.arguments[1] ? unwrapTypeAndParens(call.arguments[1]) : undefined;
    if (
      target &&
      source &&
      call.arguments.length === 2 &&
      ts.isIdentifier(source) &&
      isProcessEnvExpr(target, shadowed) &&
      snapshots.envWhole.has(source.text)
    ) {
      return true;
    }
    const protoOwner = target ? resolveBuiltinPrototypeOwner(target, shadowed) : null;
    if (protoOwner !== null && source && ts.isIdentifier(source)) {
      const saved = snapshots.prototypes.get(source.text);
      return Boolean(saved && saved.owner === protoOwner);
    }
  }

  if (
    (receiver.text === 'Object' || receiver.text === 'Reflect') &&
    method === 'defineProperty' &&
    call.arguments.length >= 3
  ) {
    const base = classifyBaseContainerTarget(call.arguments[0], shadowed);
    const propArg = call.arguments[1] ? unwrapTypeAndParens(call.arguments[1]) : undefined;
    const descArg = call.arguments[2] ? unwrapTypeAndParens(call.arguments[2]) : undefined;
    if (base && propArg && ts.isStringLiteralLike(propArg) && descArg && ts.isIdentifier(descArg)) {
      const target = buildPropertyTarget(base, propArg.text);
      return isSavedVarMatchingTarget(descArg.text, target, snapshots);
    }
  }

  return false;
}

function isSavedVarMatchingTarget(
  varName: string,
  target: GlobalMutationTarget,
  snapshots: SnapshotRegistry,
): boolean {
  if (target.kind === 'env') {
    if (target.targetKey === null) return snapshots.envWhole.has(varName);
    return snapshots.envKeys.get(varName) === target.targetKey;
  }
  if (target.kind === 'global' && target.targetKey !== null) {
    return snapshots.globals.get(varName) === target.targetKey;
  }
  if (target.kind === 'prototype' && target.rootGroup !== null) {
    const saved = snapshots.prototypes.get(varName);
    if (!saved || saved.owner !== target.rootGroup) return false;
    if (target.targetKey === null) return saved.prop === null;
    return saved.prop === target.targetKey.slice(target.rootGroup.length + 1);
  }
  return false;
}

function isSnapshotRestorationAssignment(
  node: ts.BinaryExpression,
  snapshots: SnapshotRegistry,
  shadowed: ReadonlySet<string>,
): boolean {
  if (node.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return false;
  const target = classifyMutationTarget(node.left, shadowed);
  if (!target) return false;

  const rhs = unwrapTypeAndParens(node.right);
  if (target.kind === 'env' && target.targetKey === null) {
    return (
      (ts.isIdentifier(rhs) && snapshots.envWhole.has(rhs.text)) ||
      isSpreadOfWholeEnvSnapshot(rhs, snapshots)
    );
  }

  if (ts.isIdentifier(rhs)) {
    return isSavedVarMatchingTarget(rhs.text, target, snapshots);
  }
  return false;
}

function recordCleanupTarget(target: GlobalMutationTarget, caps: CleanupCapabilities): void {
  if (target.kind === 'env') {
    if (target.targetKey !== null) {
      caps.cleanEnvKeys.add(target.targetKey);
    } else {
      caps.cleanAllEnv = true;
    }
    return;
  }
  if (target.kind === 'global') {
    if (target.targetKey !== null) {
      caps.cleanGlobalPaths.add(target.targetKey);
    } else if (target.rootGroup !== null) {
      caps.cleanGlobalPaths.add(target.rootGroup);
    } else {
      caps.cleanAllGlobals = true;
    }
    return;
  }
  if (target.kind === 'chdir') {
    caps.cleanChdir = true;
    return;
  }
  if (target.targetKey !== null) {
    caps.cleanPrototypeKeys.add(target.targetKey);
  } else if (target.rootGroup !== null) {
    caps.cleanPrototypeOwners.add(target.rootGroup);
  }
}

function classifyFrameworkCleanupExpr(
  expr: ts.Expression,
  shadowed: ReadonlySet<string>,
): 'env' | 'global' | null {
  const unwrapped = unwrapTypeAndParens(expr);
  if (!ts.isPropertyAccessExpression(unwrapped)) return null;
  const receiver = unwrapTypeAndParens(unwrapped.expression);
  if (!ts.isIdentifier(receiver) || shadowed.has(receiver.text)) return null;

  const host = receiver.text;
  const method = unwrapped.name.text;
  if (host === 'vi' && method === 'unstubAllEnvs') return 'env';
  if (host === 'vi' && method === 'unstubAllGlobals') return 'global';
  if ((host === 'jest' || host === 'vi') && method === 'resetModules') return 'env';
  return null;
}

function collectCleanups(
  root: ts.Node,
  localHelpers: ReadonlyMap<string, ts.FunctionLikeDeclaration>,
  visitedHelpers: Set<string>,
  shadowed: ReadonlySet<string>,
  caps: CleanupCapabilities,
): void {
  function visit(node: ts.Node, activeShadows: ReadonlySet<string>): void {
    const localShadows = collectChildScopeShadows(node, false);
    const nextShadows =
      localShadows.size > 0 ? new Set([...activeShadows, ...localShadows]) : activeShadows;

    if (ts.isCallExpression(node)) {
      const frameworkCleanup = classifyFrameworkCleanupExpr(node.expression, nextShadows);
      if (frameworkCleanup === 'env') {
        caps.cleanAllEnv = true;
      } else if (frameworkCleanup === 'global') {
        caps.cleanAllGlobals = true;
      } else {
        for (const target of extractCallTargets(node, nextShadows)) {
          recordCleanupTarget(target, caps);
        }

        const callee = unwrapTypeAndParens(node.expression);
        if (ts.isIdentifier(callee)) {
          const helperFn = localHelpers.get(callee.text);
          if (helperFn && !visitedHelpers.has(callee.text)) {
            visitedHelpers.add(callee.text);
            collectCleanups(helperFn, localHelpers, visitedHelpers, nextShadows, caps);
          }
        }
      }
    } else if (ts.isDeleteExpression(node)) {
      const target = classifyMutationTarget(node.expression, nextShadows);
      if (target) {
        recordCleanupTarget(target, caps);
      }
    } else if (ts.isBinaryExpression(node) && isAssignmentOperator(node.operatorToken.kind)) {
      const target = classifyMutationTarget(node.left, nextShadows);
      if (target) {
        recordCleanupTarget(target, caps);
      }
    }

    node.forEachChild((child) => visit(child, nextShadows));
  }

  visit(root, shadowed);
}

function collectHookCleanups(
  hookCall: ts.CallExpression,
  localHelpers: ReadonlyMap<string, ts.FunctionLikeDeclaration>,
  shadowed: ReadonlySet<string>,
  caps: CleanupCapabilities,
): void {
  for (const arg of hookCall.arguments) {
    const unwrapped = unwrapTypeAndParens(arg);
    const frameworkCleanup = classifyFrameworkCleanupExpr(unwrapped, shadowed);
    if (frameworkCleanup === 'env') {
      caps.cleanAllEnv = true;
      continue;
    }
    if (frameworkCleanup === 'global') {
      caps.cleanAllGlobals = true;
      continue;
    }
    if (ts.isArrowFunction(unwrapped) || ts.isFunctionExpression(unwrapped)) {
      collectCleanups(unwrapped, localHelpers, new Set(), shadowed, caps);
    } else if (ts.isIdentifier(unwrapped)) {
      const helperFn = localHelpers.get(unwrapped.text);
      if (helperFn) {
        collectCleanups(helperFn, localHelpers, new Set([unwrapped.text]), shadowed, caps);
      }
    }
  }
}

function isTargetCleaned(target: GlobalMutationTarget, caps: CleanupCapabilities): boolean {
  if (target.kind === 'env') {
    if (caps.cleanAllEnv) return true;
    return target.targetKey !== null && caps.cleanEnvKeys.has(target.targetKey);
  }
  if (target.kind === 'global') {
    if (caps.cleanAllGlobals) return true;
    if (target.targetKey !== null) {
      if (caps.cleanGlobalPaths.has(target.targetKey)) return true;
      const parts = target.targetKey.split('.');
      for (let i = 1; i < parts.length; i += 1) {
        if (caps.cleanGlobalPaths.has(parts.slice(0, i).join('.'))) {
          return true;
        }
      }
    }
    return target.rootGroup !== null && caps.cleanGlobalPaths.has(target.rootGroup);
  }
  if (target.kind === 'chdir') {
    return caps.cleanChdir;
  }
  if (target.rootGroup !== null && caps.cleanPrototypeOwners.has(target.rootGroup)) {
    return true;
  }
  return target.targetKey !== null && caps.cleanPrototypeKeys.has(target.targetKey);
}

function formatUncleanedMutationHint(target: GlobalMutationTarget): string {
  if (target.kind === 'env') {
    return `Restore the previous value in afterEach()/afterAll() or try..finally (e.g. delete ${target.label} or restore a saved snapshot), call vi.unstubAllEnvs() / jest.resetModules(), or use vi.stubEnv().`;
  }
  if (target.kind === 'global') {
    return `Delete or restore ${target.label} in afterEach()/afterAll() or try..finally, call vi.unstubAllGlobals(), or use vi.stubGlobal() / vi.spyOn() with restoreAllMocks().`;
  }
  if (target.kind === 'chdir') {
    return 'Save process.cwd() before calling process.chdir() and restore it in afterEach()/afterAll() or a try..finally block.';
  }
  return `Avoid monkey-patching ${target.label} directly; use vi.spyOn() / jest.spyOn() with restoreAllMocks(), or save and restore the original property in afterEach()/try..finally.`;
}

function collectModuleShadows(source: ts.SourceFile): Set<string> {
  const shadows = new Set<string>();
  for (const stmt of source.statements) {
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        collectBindingNames(decl.name, shadows);
      }
    } else if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) && stmt.name) {
      shadows.add(stmt.name.text);
    } else if (ts.isImportDeclaration(stmt) && stmt.importClause) {
      const specifier = ts.isStringLiteral(stmt.moduleSpecifier) ? stmt.moduleSpecifier.text : '';
      const isBuiltinProcessImport = specifier === 'process' || specifier === 'node:process';
      if (stmt.importClause.name && !isBuiltinProcessImport) {
        shadows.add(stmt.importClause.name.text);
      }
      const bindings = stmt.importClause.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings) && !isBuiltinProcessImport) {
        shadows.add(bindings.name.text);
      } else if (bindings && ts.isNamedImports(bindings)) {
        for (const el of bindings.elements) {
          if (!(isBuiltinProcessImport && (el.propertyName?.text ?? el.name.text) === 'process')) {
            shadows.add(el.name.text);
          }
        }
      }
    }
  }
  return shadows;
}

/**
 * Flags direct mutations to `process.env.*`, `globalThis.*`/`global.*`/`window.*`,
 * `process.chdir(...)`, or built-in `.prototype` monkey-patches inside `it`/`test` or
 * `beforeEach`/`beforeAll`/`before` hooks when no cleanup or restoration protects
 * that scope.
 */
export const uncleanedGlobalEnvMutation: Rule = (context) => {
  const findings: Finding[] = [];
  const reportedNodePositions = new Set<number>();

  function inspectContainerBody(
    containerNode: ts.Node,
    containerKind: 'test' | 'hook',
    containerLabel: string,
    scopeCleanups: CleanupCapabilities,
    localHelpers: ReadonlyMap<string, ts.FunctionLikeDeclaration>,
    inheritedSnapshots: SnapshotRegistry,
    inheritedShadows: ReadonlySet<string>,
  ): void {
    const baseShadows = new Set(inheritedShadows);
    for (const name of collectChildScopeShadows(containerNode, false)) {
      baseShadows.add(name);
    }
    const snapshots = cloneSnapshotRegistry(inheritedSnapshots);
    collectSnapshotsInNode(containerNode, snapshots, baseShadows, true);
    const bodyHelpers = ts.isBlock(containerNode)
      ? collectLocalFunctions(containerNode.statements, localHelpers)
      : localHelpers;

    function emitFinding(
      mutationNode: ts.Node,
      targets: readonly GlobalMutationTarget[],
      activeCleanups: CleanupCapabilities,
    ): void {
      const uncleaned = targets.filter((t) => !isTargetCleaned(t, activeCleanups));
      if (uncleaned.length === 0) return;

      const [primary] = uncleaned;
      if (!primary) return;
      const startPos = mutationNode.getStart(context.source);
      if (reportedNodePositions.has(startPos)) return;
      reportedNodePositions.add(startPos);

      const targetDesc = uncleaned.map((t) => t.label).join(', ');
      const subject =
        containerKind === 'test' ? `Test "${containerLabel}"` : `Hook "${containerLabel}"`;

      findings.push(
        finding(
          context,
          mutationNode,
          'uncleaned-global-env-mutation',
          'P2',
          `${subject} mutates ${targetDesc} without cleanup or restoration, risking cross-test state pollution.`,
          formatUncleanedMutationHint(primary),
        ),
      );
    }

    function isReflectDeleteCall(node: ts.CallExpression): boolean {
      const callee = unwrapTypeAndParens(node.expression);
      return (
        ts.isPropertyAccessExpression(callee) &&
        callee.name.text === 'deleteProperty' &&
        ts.isIdentifier(callee.expression) &&
        callee.expression.text === 'Reflect'
      );
    }

    function visit(
      node: ts.Node,
      activeCleanups: CleanupCapabilities,
      activeShadows: ReadonlySet<string>,
      visitedHelpers: ReadonlySet<string>,
      catchDeleteSuppress: CleanupCapabilities | null,
      rootNode: ts.Node,
    ): void {
      if (node !== rootNode && ts.isCallExpression(node) && !isCurriedCallPrefix(node)) {
        if (isTestCall(node) || isSuiteCall(node) || globalEnvHookKindOf(node) !== null) {
          return;
        }
      }

      if (node !== rootNode && ts.isFunctionDeclaration(node)) {
        return;
      }

      if (
        node !== rootNode &&
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer &&
        (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)) &&
        bodyHelpers.get(node.name.text) === node.initializer
      ) {
        return;
      }

      let nextShadows = activeShadows;
      if (node !== rootNode) {
        const localShadows = collectChildScopeShadows(node, false);
        if (localShadows.size > 0) {
          nextShadows = new Set([...activeShadows, ...localShadows]);
        }
      }

      if (ts.isTryStatement(node)) {
        let tryCleanups = activeCleanups;
        if (node.finallyBlock) {
          tryCleanups = cloneCleanupCapabilities(activeCleanups);
          collectCleanups(node.finallyBlock, bodyHelpers, new Set(), nextShadows, tryCleanups);
        }
        visit(node.tryBlock, tryCleanups, nextShadows, visitedHelpers, catchDeleteSuppress, rootNode);
        if (node.catchClause) {
          const tryMutated = emptyCleanupCapabilities();
          collectCleanups(node.tryBlock, bodyHelpers, new Set(), nextShadows, tryMutated);
          visit(node.catchClause, tryCleanups, nextShadows, visitedHelpers, tryMutated, rootNode);
        }
        return;
      }

      if (ts.isBinaryExpression(node) && isAssignmentOperator(node.operatorToken.kind)) {
        if (!isSnapshotRestorationAssignment(node, snapshots, nextShadows)) {
          const target = classifyMutationTarget(node.left, nextShadows);
          if (target) {
            emitFinding(node, [target], activeCleanups);
          }
        }
      } else if (isIncrementOrDecrement(node)) {
        const target = classifyMutationTarget(node.operand, nextShadows);
        if (target) {
          emitFinding(node, [target], activeCleanups);
        }
      } else if (ts.isDeleteExpression(node)) {
        const target = classifyMutationTarget(node.expression, nextShadows);
        if (target && !(catchDeleteSuppress && isTargetCleaned(target, catchDeleteSuppress))) {
          emitFinding(node, [target], activeCleanups);
        }
      } else if (ts.isCallExpression(node)) {
        if (!isSnapshotRestorationCall(node, snapshots, nextShadows)) {
          const targets = extractCallTargets(node, nextShadows);
          if (
            targets.length > 0 &&
            !(
              catchDeleteSuppress &&
              isReflectDeleteCall(node) &&
              targets.every((t) => isTargetCleaned(t, catchDeleteSuppress))
            )
          ) {
            emitFinding(node, targets, activeCleanups);
          }
        }

        const callee = unwrapTypeAndParens(node.expression);
        if (ts.isIdentifier(callee)) {
          const helperFn = bodyHelpers.get(callee.text);
          if (helperFn && helperFn.body && !visitedHelpers.has(callee.text)) {
            const nextVisited = new Set(visitedHelpers);
            nextVisited.add(callee.text);
            const helperShadows = new Set([
              ...nextShadows,
              ...collectChildScopeShadows(helperFn, false),
              ...collectChildScopeShadows(helperFn.body, false),
            ]);
            visit(
              helperFn.body,
              activeCleanups,
              helperShadows,
              nextVisited,
              catchDeleteSuppress,
              helperFn.body,
            );
          }
        }
      }

      node.forEachChild((child) =>
        visit(child, activeCleanups, nextShadows, visitedHelpers, catchDeleteSuppress, rootNode),
      );
    }

    visit(containerNode, scopeCleanups, baseShadows, new Set(), null, containerNode);
  }

  function inspectScope(
    scopeRoot: ts.SourceFile | ts.Block,
    inheritedCleanups: CleanupCapabilities,
    inheritedHelpers: ReadonlyMap<string, ts.FunctionLikeDeclaration>,
    inheritedSnapshots: SnapshotRegistry,
    inheritedShadows: ReadonlySet<string>,
  ): void {
    const localHelpers = collectLocalFunctions(scopeRoot.statements, inheritedHelpers);
    const scopeShadows = new Set(inheritedShadows);
    if (ts.isSourceFile(scopeRoot)) {
      for (const name of collectModuleShadows(scopeRoot)) {
        scopeShadows.add(name);
      }
    } else {
      for (const name of collectChildScopeShadows(scopeRoot, false)) {
        scopeShadows.add(name);
      }
    }

    const scopeSnapshots = cloneSnapshotRegistry(inheritedSnapshots);
    collectSnapshotsInNode(scopeRoot, scopeSnapshots, scopeShadows, false);

    const scopeCleanups = cloneCleanupCapabilities(inheritedCleanups);

    function resolveHookCallbacks(
      call: ts.CallExpression,
    ): ts.FunctionLikeDeclaration[] {
      const fns: ts.FunctionLikeDeclaration[] = [];
      for (const arg of call.arguments) {
        const unwrapped = unwrapTypeAndParens(arg);
        if (ts.isArrowFunction(unwrapped) || ts.isFunctionExpression(unwrapped)) {
          fns.push(unwrapped);
        } else if (ts.isIdentifier(unwrapped)) {
          const helperFn = localHelpers.get(unwrapped.text);
          if (helperFn) fns.push(helperFn);
        }
      }
      return fns;
    }

    function collectHooksAndSetupSnapshots(node: ts.Node): void {
      if (node !== scopeRoot && ts.isCallExpression(node) && !isCurriedCallPrefix(node)) {
        const call: ts.CallExpression = node;
        const hookKind = globalEnvHookKindOf(call);
        if (hookKind === 'cleanup') {
          collectHookCleanups(call, localHelpers, scopeShadows, scopeCleanups);
          return;
        }
        if (hookKind === 'setup') {
          for (const fn of resolveHookCallbacks(call)) {
            collectSnapshotsInNode(fn, scopeSnapshots, scopeShadows, true);
          }
          return;
        }
        if (isSuiteCall(call) || isTestCall(call)) return;
      }
      if (node !== scopeRoot && isFunctionWithBody(node)) return;
      node.forEachChild(collectHooksAndSetupSnapshots);
    }

    collectHooksAndSetupSnapshots(scopeRoot);

    function visitScopeItems(node: ts.Node): void {
      if (node !== scopeRoot && ts.isCallExpression(node) && !isCurriedCallPrefix(node)) {
        const call: ts.CallExpression = node;
        const hookKind = globalEnvHookKindOf(call);
        if (hookKind === 'cleanup') return;
        if (hookKind === 'setup') {
          const callee = unwrapParens(call.expression);
          const hookLabel = ts.isIdentifier(callee)
            ? callee.text
            : ts.isPropertyAccessExpression(callee)
              ? callee.name.text
              : 'beforeEach';
          for (const fn of resolveHookCallbacks(call)) {
            if (!fn.body) continue;
            const fnShadows = new Set([
              ...scopeShadows,
              ...collectChildScopeShadows(fn, false),
            ]);
            inspectContainerBody(
              fn.body,
              'hook',
              hookLabel,
              scopeCleanups,
              localHelpers,
              scopeSnapshots,
              fnShadows,
            );
          }
          return;
        }

        if (isSuiteCall(call)) {
          const suiteFn = testCallbackOf(call);
          if (suiteFn && ts.isBlock(suiteFn.body)) {
            const suiteShadows = new Set([
              ...scopeShadows,
              ...collectChildScopeShadows(suiteFn, false),
            ]);
            inspectScope(
              suiteFn.body,
              scopeCleanups,
              localHelpers,
              scopeSnapshots,
              suiteShadows,
            );
          }
          return;
        }

        if (isTestCall(call)) {
          const testFn = testCallbackOf(call);
          if (testFn) {
            const testShadows = new Set([
              ...scopeShadows,
              ...collectChildScopeShadows(testFn, false),
            ]);
            inspectContainerBody(
              testFn.body,
              'test',
              titleOf(call),
              scopeCleanups,
              localHelpers,
              scopeSnapshots,
              testShadows,
            );
          }
          return;
        }
      }

      if (node !== scopeRoot && isFunctionWithBody(node)) return;
      node.forEachChild(visitScopeItems);
    }

    visitScopeItems(scopeRoot);
  }

  inspectScope(
    context.source,
    emptyCleanupCapabilities(),
    new Map(),
    emptySnapshotRegistry(),
    new Set(),
  );
  return findings;
};

const NEGATED_THROW_MODIFIERS = new Set(['not', 'rejects', 'resolves']);

interface ParsedNegatedThrowWithArg {
  readonly method: string;
  readonly label: string;
}

function parseNegatedToThrowWithArgument(
  node: ts.CallExpression,
): ParsedNegatedThrowWithArg | null {
  const callee = unwrapTypeAndParens(node.expression);
  if (!ts.isPropertyAccessExpression(callee)) return null;

  const method = callee.name.text;
  if (!THROW_MATCHERS.has(method) || node.arguments.length === 0) return null;

  let current: ts.Expression = unwrapTypeAndParens(callee.expression);
  const chainModifiers: string[] = [];
  let notCount = 0;

  while (ts.isPropertyAccessExpression(current)) {
    const modifier = current.name.text;
    if (!NEGATED_THROW_MODIFIERS.has(modifier)) return null;
    chainModifiers.push(modifier);
    if (modifier === 'not') notCount += 1;
    current = unwrapTypeAndParens(current.expression);
  }

  if (notCount % 2 === 0) return null;
  if (!ts.isCallExpression(current) || calleeName(current.expression) !== 'expect') {
    return null;
  }

  chainModifiers.reverse();
  const label = `expect(...).${chainModifiers.join('.')}.${method}(...)`;
  return { method, label };
}

/**
 * Flags negated throw assertions called with an argument such as
 * `expect(fn).not.toThrow(CustomError)`, `expect(fn).not.toThrowError('msg')`,
 * `expect(p).rejects.not.toThrow(/foo/)`, or `expect(p).not.rejects.toThrow(...)`.
 *
 * In Jest and Vitest, `.not.toThrow(arg)` silently passes if the code throws
 * any *other* unexpected error (such as `TypeError` or `ReferenceError`).
 */
export const negatedToThrowWithArgument: Rule = (context) => {
  const findings: Finding[] = [];

  walk(context.source, (node) => {
    if (!ts.isCallExpression(node)) return;

    const parsed = parseNegatedToThrowWithArgument(node);
    if (!parsed) return;

    findings.push(
      finding(
        context,
        node,
        'negated-to-throw-with-argument',
        'P1',
        `Negated throw assertion ${parsed.label} with an argument silently passes when any other unexpected error is thrown.`,
        `Call .not.${parsed.method}() with zero arguments to assert that no error is thrown, or drop .not to assert a specific expected error.`,
      ),
    );
  });

  return findings;
};

const DIRECT_SLEEP_HELPERS = new Set(['sleep', 'delay', 'wait']);
const TIMERS_PROMISES_SPECIFIERS = new Set(['timers/promises', 'node:timers/promises']);
const TIMERS_SPECIFIERS = new Set(['timers', 'node:timers']);

interface TimersPromisesBindings {
  readonly setTimeoutAliases: Set<string>;
  readonly promisesNamespaces: Set<string>;
  readonly timersNamespaces: Set<string>;
}

interface ParsedHardcodedSleep {
  readonly ms: number;
  readonly label: string;
}

function extractNumericLiteralValue(expr: ts.Expression): number | null {
  const unwrapped = unwrapTypeAndParens(expr);
  if (ts.isNumericLiteral(unwrapped)) {
    const val = Number(unwrapped.text);
    return Number.isFinite(val) ? val : null;
  }
  if (ts.isPrefixUnaryExpression(unwrapped)) {
    if (unwrapped.operator === ts.SyntaxKind.PlusToken) {
      return extractNumericLiteralValue(unwrapped.operand);
    }
    if (unwrapped.operator === ts.SyntaxKind.MinusToken) {
      const inner = extractNumericLiteralValue(unwrapped.operand);
      return inner !== null ? -inner : null;
    }
    return null;
  }
  if (ts.isBinaryExpression(unwrapped)) {
    const left = extractNumericLiteralValue(unwrapped.left);
    const right = extractNumericLiteralValue(unwrapped.right);
    if (left === null || right === null) return null;
    switch (unwrapped.operatorToken.kind) {
      case ts.SyntaxKind.AsteriskToken:
        return left * right;
      case ts.SyntaxKind.PlusToken:
        return left + right;
      case ts.SyntaxKind.MinusToken:
        return left - right;
      case ts.SyntaxKind.SlashToken:
        return right !== 0 ? left / right : null;
      default:
        return null;
    }
  }
  return null;
}

function extractPositiveNumberLiteral(expr: ts.Expression | undefined): number | null {
  if (!expr) return null;
  const val = extractNumericLiteralValue(expr);
  return val !== null && Number.isFinite(val) && val > 0 ? val : null;
}

function unwrapVoidAndParens(expr: ts.Expression): ts.Expression {
  let current = unwrapTypeAndParens(expr);
  while (ts.isVoidExpression(current)) {
    current = unwrapTypeAndParens(current.expression);
  }
  return current;
}

function extractSingleBodyExpression(body: ts.ConciseBody): ts.Expression | null {
  if (!ts.isBlock(body)) {
    return unwrapVoidAndParens(body);
  }
  if (body.statements.length !== 1) return null;
  const only = body.statements[0];
  if (!only) return null;
  if (ts.isExpressionStatement(only)) {
    return unwrapVoidAndParens(only.expression);
  }
  if (ts.isReturnStatement(only) && only.expression) {
    return unwrapVoidAndParens(only.expression);
  }
  return null;
}

function isPromiseConstructorExpr(expr: ts.Expression): boolean {
  const unwrapped = unwrapTypeAndParens(expr);
  if (ts.isIdentifier(unwrapped)) {
    return unwrapped.text === 'Promise';
  }
  return (
    ts.isPropertyAccessExpression(unwrapped) &&
    unwrapped.name.text === 'Promise' &&
    ts.isIdentifier(unwrapped.expression) &&
    GLOBAL_TIMER_HOSTS.has(unwrapped.expression.text)
  );
}

function isSetTimeoutCalleeExpr(expr: ts.Expression): boolean {
  const unwrapped = unwrapTypeAndParens(expr);
  if (ts.isIdentifier(unwrapped)) {
    return unwrapped.text === 'setTimeout';
  }
  return (
    ts.isPropertyAccessExpression(unwrapped) &&
    unwrapped.name.text === 'setTimeout' &&
    ts.isIdentifier(unwrapped.expression) &&
    GLOBAL_TIMER_HOSTS.has(unwrapped.expression.text)
  );
}

function isResolveTimerCallback(expr: ts.Expression, resolveName: string): boolean {
  const unwrapped = unwrapTypeAndParens(expr);
  if (ts.isIdentifier(unwrapped)) {
    return unwrapped.text === resolveName;
  }
  if (ts.isArrowFunction(unwrapped) || ts.isFunctionExpression(unwrapped)) {
    const single = extractSingleBodyExpression(unwrapped.body);
    if (!single || !ts.isCallExpression(single)) return false;
    const innerCallee = unwrapTypeAndParens(single.expression);
    return ts.isIdentifier(innerCallee) && innerCallee.text === resolveName;
  }
  if (ts.isCallExpression(unwrapped)) {
    const bindCallee = unwrapTypeAndParens(unwrapped.expression);
    if (ts.isPropertyAccessExpression(bindCallee) && bindCallee.name.text === 'bind') {
      const bindReceiver = unwrapTypeAndParens(bindCallee.expression);
      return ts.isIdentifier(bindReceiver) && bindReceiver.text === resolveName;
    }
  }
  return false;
}

function parsePromiseSleepExpression(node: ts.NewExpression): ParsedHardcodedSleep | null {
  if (!isPromiseConstructorExpr(node.expression)) return null;
  const executorArg = node.arguments?.[0];
  if (!executorArg) return null;

  const executor = unwrapTypeAndParens(executorArg);
  if (!ts.isArrowFunction(executor) && !ts.isFunctionExpression(executor)) return null;

  const resolveParam = executor.parameters[0];
  if (!resolveParam || !ts.isIdentifier(resolveParam.name)) return null;
  const resolveName = resolveParam.name.text;

  const singleExpr = extractSingleBodyExpression(executor.body);
  if (!singleExpr || !ts.isCallExpression(singleExpr)) return null;
  if (!isSetTimeoutCalleeExpr(singleExpr.expression)) return null;

  const callbackArg = singleExpr.arguments[0];
  const delayArg = singleExpr.arguments[1];
  if (!callbackArg) return null;

  const ms = extractPositiveNumberLiteral(delayArg);
  if (ms === null) return null;
  if (!isResolveTimerCallback(callbackArg, resolveName)) return null;

  return {
    ms,
    label: `new Promise((${resolveName}) => setTimeout(..., ${ms}))`,
  };
}

function extractRequireSpecifier(expr: ts.Expression): string | null {
  const unwrapped = unwrapTypeAndParens(expr);
  if (!ts.isCallExpression(unwrapped) || unwrapped.arguments.length !== 1) return null;
  const callee = unwrapTypeAndParens(unwrapped.expression);
  if (!ts.isIdentifier(callee) || callee.text !== 'require') return null;
  const firstArg = unwrapped.arguments[0];
  if (!firstArg) return null;
  const spec = unwrapTypeAndParens(firstArg);
  return ts.isStringLiteralLike(spec) ? spec.text : null;
}

function collectTimersPromisesBindings(source: ts.SourceFile): TimersPromisesBindings {
  const setTimeoutAliases = new Set<string>();
  const promisesNamespaces = new Set<string>(['timers', 'timersPromises', 'timerPromises']);
  const timersNamespaces = new Set<string>(['timers']);

  for (const stmt of source.statements) {
    if (
      ts.isImportDeclaration(stmt) &&
      ts.isStringLiteral(stmt.moduleSpecifier) &&
      stmt.importClause
    ) {
      const spec = stmt.moduleSpecifier.text;
      const bindings = stmt.importClause.namedBindings;
      if (TIMERS_PROMISES_SPECIFIERS.has(spec)) {
        if (stmt.importClause.name) {
          promisesNamespaces.add(stmt.importClause.name.text);
        }
        if (bindings && ts.isNamespaceImport(bindings)) {
          promisesNamespaces.add(bindings.name.text);
        } else if (bindings && ts.isNamedImports(bindings)) {
          for (const el of bindings.elements) {
            const importedName = el.propertyName?.text ?? el.name.text;
            if (importedName === 'setTimeout') {
              setTimeoutAliases.add(el.name.text);
            }
          }
        }
      } else if (TIMERS_SPECIFIERS.has(spec)) {
        if (stmt.importClause.name) {
          timersNamespaces.add(stmt.importClause.name.text);
        }
        if (bindings && ts.isNamespaceImport(bindings)) {
          timersNamespaces.add(bindings.name.text);
        } else if (bindings && ts.isNamedImports(bindings)) {
          for (const el of bindings.elements) {
            const importedName = el.propertyName?.text ?? el.name.text;
            if (importedName === 'promises') {
              promisesNamespaces.add(el.name.text);
            }
          }
        }
      }
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!decl.initializer) continue;
        const init = unwrapTypeAndParens(decl.initializer);
        const directSpec = extractRequireSpecifier(init);
        if (directSpec !== null) {
          if (TIMERS_PROMISES_SPECIFIERS.has(directSpec)) {
            if (ts.isIdentifier(decl.name)) {
              promisesNamespaces.add(decl.name.text);
            } else if (ts.isObjectBindingPattern(decl.name)) {
              for (const el of decl.name.elements) {
                if (!ts.isBindingElement(el) || !ts.isIdentifier(el.name)) continue;
                const propKey = el.propertyName ? staticMemberKey(el.propertyName) : el.name.text;
                if (propKey === 'setTimeout') {
                  setTimeoutAliases.add(el.name.text);
                }
              }
            }
          } else if (TIMERS_SPECIFIERS.has(directSpec)) {
            if (ts.isIdentifier(decl.name)) {
              timersNamespaces.add(decl.name.text);
            } else if (ts.isObjectBindingPattern(decl.name)) {
              for (const el of decl.name.elements) {
                if (!ts.isBindingElement(el) || !ts.isIdentifier(el.name)) continue;
                const propKey = el.propertyName ? staticMemberKey(el.propertyName) : el.name.text;
                if (propKey === 'promises') {
                  promisesNamespaces.add(el.name.text);
                }
              }
            }
          }
        } else if (ts.isPropertyAccessExpression(init) && init.name.text === 'promises') {
          const baseSpec = extractRequireSpecifier(init.expression);
          if (baseSpec !== null && TIMERS_SPECIFIERS.has(baseSpec)) {
            if (ts.isIdentifier(decl.name)) {
              promisesNamespaces.add(decl.name.text);
            } else if (ts.isObjectBindingPattern(decl.name)) {
              for (const el of decl.name.elements) {
                if (!ts.isBindingElement(el) || !ts.isIdentifier(el.name)) continue;
                const propKey = el.propertyName ? staticMemberKey(el.propertyName) : el.name.text;
                if (propKey === 'setTimeout') {
                  setTimeoutAliases.add(el.name.text);
                }
              }
            }
          }
        }
      }
    }
  }

  return { setTimeoutAliases, promisesNamespaces, timersNamespaces };
}

function isMockFactoryCallExpr(expr: ts.CallExpression): boolean {
  const callee = unwrapTypeAndParens(expr.expression);
  if (!ts.isPropertyAccessExpression(callee)) return false;
  const receiver = unwrapTypeAndParens(callee.expression);
  if (!ts.isIdentifier(receiver)) return false;
  const host = receiver.text;
  const method = callee.name.text;
  if (TEST_FRAMEWORK_GLOBALS.has(host) && method === 'fn') return true;
  if (host === 'sinon' && (method === 'fn' || method === 'spy' || method === 'stub')) return true;
  return false;
}

function isMockFactoryExpression(expr: ts.Expression): boolean {
  let current = unwrapTypeAndParens(expr);
  while (ts.isCallExpression(current)) {
    if (isMockFactoryCallExpr(current)) return true;
    const callee = unwrapTypeAndParens(current.expression);
    if (!ts.isPropertyAccessExpression(callee)) break;
    current = unwrapTypeAndParens(callee.expression);
  }
  return false;
}

function collectMockedBindingNames(
  statements: ts.NodeArray<ts.Statement>,
  inherited: ReadonlySet<string>,
): Set<string> {
  const mocked = new Set(inherited);
  for (const stmt of statements) {
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.initializer && isMockFactoryExpression(decl.initializer)) {
          mocked.add(decl.name.text);
        }
      }
    }
  }
  return mocked;
}

function parseSleepHelperCall(
  node: ts.CallExpression,
  source: ts.SourceFile,
  bindings: TimersPromisesBindings,
  mockedNames: ReadonlySet<string>,
): ParsedHardcodedSleep | null {
  const callee = unwrapTypeAndParens(node.expression);

  if (ts.isIdentifier(callee)) {
    const name = callee.text;
    if (mockedNames.has(name)) return null;
    if (
      !DIRECT_SLEEP_HELPERS.has(name) &&
      name !== 'setTimeout' &&
      !bindings.setTimeoutAliases.has(name)
    ) {
      return null;
    }
    const ms = extractPositiveNumberLiteral(node.arguments[0]);
    if (ms === null) return null;
    return { ms, label: `${name}(${ms})` };
  }

  if (ts.isPropertyAccessExpression(callee)) {
    const method = callee.name.text;
    const receiver = unwrapTypeAndParens(callee.expression);

    if (method === 'waitForTimeout') {
      const ms = extractPositiveNumberLiteral(node.arguments[0]);
      if (ms === null) return null;
      return { ms, label: `${callee.getText(source)}(${ms})` };
    }

    if (
      method === 'wait' &&
      ts.isIdentifier(receiver) &&
      receiver.text === 'cy' &&
      !mockedNames.has('cy')
    ) {
      const ms = extractPositiveNumberLiteral(node.arguments[0]);
      if (ms === null) return null;
      return { ms, label: `cy.wait(${ms})` };
    }

    if (method === 'setTimeout') {
      if (
        ts.isIdentifier(receiver) &&
        bindings.promisesNamespaces.has(receiver.text) &&
        !mockedNames.has(receiver.text)
      ) {
        const ms = extractPositiveNumberLiteral(node.arguments[0]);
        if (ms === null) return null;
        return { ms, label: `${receiver.text}.setTimeout(${ms})` };
      }
      if (ts.isPropertyAccessExpression(receiver) && receiver.name.text === 'promises') {
        const root = unwrapTypeAndParens(receiver.expression);
        if (
          ts.isIdentifier(root) &&
          bindings.timersNamespaces.has(root.text) &&
          !mockedNames.has(root.text)
        ) {
          const ms = extractPositiveNumberLiteral(node.arguments[0]);
          if (ms === null) return null;
          return { ms, label: `${root.text}.promises.setTimeout(${ms})` };
        }
      }
    }
  }

  return null;
}

/**
 * Flags hardcoded real wall-clock sleeps inside `it`/`test` bodies:
 * `new Promise((resolve) => setTimeout(resolve, ms))` (or `setTimeout(() => resolve(), ms)`),
 * direct helper calls `sleep(ms)` / `delay(ms)` / `wait(ms)` / `timers/promises`
 * `setTimeout(ms)` (`timersPromises.setTimeout(ms)`, `timers.promises.setTimeout(ms)`),
 * `page.waitForTimeout(ms)`, and `cy.wait(ms)` with positive numeric literal `ms > 0`.
 *
 * Exempts tests/suites where fake timers (`jest.useFakeTimers()`, `vi.useFakeTimers()`,
 * `sinon.useFakeTimers()`, `cy.clock()`, etc.) are active and 0ms macrotask flushes.
 */
export const hardcodedSleepInTest: Rule = (context) => {
  const findings: Finding[] = [];
  const timersBindings = collectTimersPromisesBindings(context.source);

  function isFakeTimersActiveAt(
    baseState: ClockMockState,
    events: readonly ClockControlEvent[],
    targetPos: number,
    testAdvancesFakeTimers: boolean,
  ): boolean {
    const state = cloneClockMockState(baseState);
    let sawDisableBefore = false;
    for (const ev of events) {
      if (ev.pos >= targetPos) break;
      applyClockControlEffect(state, ev.effect);
      if (ev.effect === 'disableFakeTimers' || ev.effect === 'restoreAllSinon') {
        sawDisableBefore = true;
      } else if (ev.effect === 'enableFakeTimers') {
        sawDisableBefore = false;
      }
    }
    if (state.fakeTimers) return true;
    return !sawDisableBefore && testAdvancesFakeTimers;
  }

  function inspectTest(
    testNode: ts.CallExpression,
    suiteState: ClockMockState,
    inheritedHelpers: ReadonlyMap<string, ts.FunctionLikeDeclaration>,
    inheritedFakeVars: ReadonlySet<string>,
    inheritedMocked: ReadonlySet<string>,
  ): void {
    const testFn = testCallbackOf(testNode);
    if (!testFn) return;

    const testBody = testFn.body;
    const localHelpers = ts.isBlock(testBody)
      ? collectLocalFunctions(testBody.statements, inheritedHelpers)
      : inheritedHelpers;
    const testMocked = ts.isBlock(testBody)
      ? collectMockedBindingNames(testBody.statements, inheritedMocked)
      : inheritedMocked;
    const testFakeVars = new Set(inheritedFakeVars);
    const events = collectClockEvents(testBody, localHelpers, testFakeVars, 'test').sort(
      (a, b) => a.pos - b.pos,
    );
    const testAdvancesTimers = advancesFakeTimers(testBody);
    const title = titleOf(testNode);

    function recordSleep(reportNode: ts.Node, parsed: ParsedHardcodedSleep): void {
      if (isFakeTimersActiveAt(suiteState, events, reportNode.getStart(), testAdvancesTimers)) {
        return;
      }
      findings.push(
        finding(
          context,
          reportNode,
          'hardcoded-sleep-in-test',
          'P2',
          `Test "${title}" uses a hardcoded wall-clock sleep of ${parsed.ms}ms via ${parsed.label}, slowing tests and causing CI flakiness.`,
          'Replace fixed wall-clock sleeps with fake timers (jest.useFakeTimers() / vi.useFakeTimers() + advanceTimersByTime), condition polling (waitFor / expect.poll), or a 0ms tick flush.',
        ),
      );
    }

    function visitBody(inner: ts.Node, activeMocked: ReadonlySet<string>): void {
      if (inner !== testBody && ts.isCallExpression(inner) && !isCurriedCallPrefix(inner)) {
        if (isTestCall(inner) || isSuiteCall(inner)) return;
      }

      const nextMocked =
        inner !== testBody && ts.isBlock(inner)
          ? collectMockedBindingNames(inner.statements, activeMocked)
          : activeMocked;

      if (ts.isNewExpression(inner)) {
        const parsed = parsePromiseSleepExpression(inner);
        if (parsed) {
          recordSleep(inner, parsed);
          return;
        }
      } else if (ts.isCallExpression(inner)) {
        const parsed = parseSleepHelperCall(inner, context.source, timersBindings, nextMocked);
        if (parsed) {
          recordSleep(inner, parsed);
          return;
        }
      }

      inner.forEachChild((child) => visitBody(child, nextMocked));
    }

    visitBody(testBody, testMocked);
  }

  function inspectScope(
    scopeRoot: ts.SourceFile | ts.Block,
    inheritedState: ClockMockState,
    inheritedHelpers: ReadonlyMap<string, ts.FunctionLikeDeclaration>,
    inheritedFakeVars: ReadonlySet<string>,
    inheritedMocked: ReadonlySet<string>,
  ): void {
    const localHelpers = collectLocalFunctions(scopeRoot.statements, inheritedHelpers);
    const scopeMocked = collectMockedBindingNames(scopeRoot.statements, inheritedMocked);
    const scopeFakeVars = new Set(inheritedFakeVars);
    const scopeEvents = collectClockEvents(scopeRoot, localHelpers, scopeFakeVars, 'scope').sort(
      (a, b) => a.pos - b.pos,
    );
    const scopeState = cloneClockMockState(inheritedState);
    for (const ev of scopeEvents) {
      applyClockControlEffect(scopeState, ev.effect);
    }

    function visit(node: ts.Node): void {
      if (node !== scopeRoot && ts.isCallExpression(node) && !isCurriedCallPrefix(node)) {
        if (clockHookKindOf(node) !== null) return;
        if (isSuiteCall(node)) {
          const suiteBody = bodyOf(node);
          if (suiteBody && ts.isBlock(suiteBody)) {
            inspectScope(suiteBody, scopeState, localHelpers, scopeFakeVars, scopeMocked);
          }
          return;
        }
        if (isTestCall(node)) {
          inspectTest(node, scopeState, localHelpers, scopeFakeVars, scopeMocked);
          return;
        }
      }
      node.forEachChild(visit);
    }

    visit(scopeRoot);
  }

  inspectScope(context.source, emptyClockMockState(), new Map(), new Set(), new Set());
  return findings;
};

export interface RuleDescriptor {
  readonly id: string;
  readonly severity: Severity;
  readonly rule: Rule;
}

export const RULE_CATALOG: readonly RuleDescriptor[] = [
  { id: 'no-assertion', severity: 'P1', rule: noAssertion },
  { id: 'expect-without-matcher', severity: 'P1', rule: expectWithoutMatcher },
  { id: 'tautology', severity: 'P1', rule: tautology },
  { id: 'identical-expression', severity: 'P1', rule: identicalExpression },
  { id: 'skipped-test', severity: 'P3', rule: skippedTest },
  { id: 'focused-test', severity: 'P1', rule: focusedTest },
  { id: 'missing-await', severity: 'P1', rule: missingAwait },
  { id: 'assertion-in-catch', severity: 'P1', rule: assertionInCatch },
  { id: 'redundant-boolean-assertion', severity: 'P2', rule: redundantBooleanAssertion },
  { id: 'floating-timer-assertion', severity: 'P1', rule: floatingTimerAssertion },
  { id: 'vacuous-assertion', severity: 'P1', rule: vacuousAssertion },
  { id: 'duplicate-test-title', severity: 'P2', rule: duplicateTestTitle },
  { id: 'mock-without-assertion', severity: 'P2', rule: mockWithoutAssertion },
  { id: 'uninvoked-matcher', severity: 'P1', rule: uninvokedMatcher },
  { id: 'conditional-assertion', severity: 'P2', rule: conditionalAssertion },
  { id: 'reference-equality-on-literal', severity: 'P1', rule: referenceEqualityOnLiteral },
  { id: 'unreturned-promise-assertion', severity: 'P1', rule: unreturnedPromiseAssertion },
  { id: 'swallowed-assertion-error', severity: 'P1', rule: swallowedAssertionError },
  { id: 'async-callback-in-sync-iterator', severity: 'P1', rule: asyncCallbackInSyncIterator },
  { id: 'non-deterministic-test-input', severity: 'P2', rule: nonDeterministicTestInput },
  { id: 'shared-mutable-test-state', severity: 'P2', rule: sharedMutableTestState },
  { id: 'async-test-with-done-callback', severity: 'P1', rule: asyncTestWithDoneCallback },
  { id: 'weak-mock-call-assertion', severity: 'P2', rule: weakMockCallAssertion },
  { id: 'early-return-before-assertion', severity: 'P1', rule: earlyReturnBeforeAssertion },
  { id: 'mutable-clock-without-fake-timers', severity: 'P2', rule: mutableClockWithoutFakeTimers },
  { id: 'unawaited-testing-library-async', severity: 'P1', rule: unawaitedTestingLibraryAsync },
  { id: 'broad-error-assertion', severity: 'P2', rule: broadErrorAssertion },
  { id: 'unverified-loop-assertion', severity: 'P2', rule: unverifiedLoopAssertion },
  { id: 'spy-not-restored', severity: 'P2', rule: spyNotRestored },
  { id: 'uncleaned-global-env-mutation', severity: 'P2', rule: uncleanedGlobalEnvMutation },
  { id: 'negated-to-throw-with-argument', severity: 'P1', rule: negatedToThrowWithArgument },
  { id: 'hardcoded-sleep-in-test', severity: 'P2', rule: hardcodedSleepInTest },
];

export function getRuleById(id: string): Rule | undefined {
  return RULE_CATALOG.find((entry) => entry.id === id)?.rule;
}

export const rules: readonly Rule[] = RULE_CATALOG.map((entry) => entry.rule);
