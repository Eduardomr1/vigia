import {
  hardcodedSleepInTest as exportedHardcodedSleepInTest,
  uncleanedGlobalEnvMutation as exportedUncleanedGlobalEnvMutation,
} from './index';
import { analyzeSource } from './analyze';
import {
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

function findings(code: string, rule: Parameters<typeof analyzeSource>[2]) {
  return analyzeSource('ejemplo.test.ts', code, rule);
}

describe('noAssertion', () => {
  it('detects a test with no expect', () => {
    const result = findings(
      `it('suma dos numeros', () => {
         const total = 1 + 1;
       });`,
      [noAssertion],
    );

    expect(result).toHaveLength(1);
    expect(result[0]?.rule).toBe('no-assertion');
    expect(result[0]?.message).toContain('suma dos numeros');
  });

  it('accepts a test with expect', () => {
    expect(
      findings(`it('suma', () => { expect(1 + 1).toBe(2); });`, [noAssertion]),
    ).toEqual([]);
  });

  it('recognizes an expect nested inside a callback', () => {
    expect(
      findings(
        `it('itera', () => { [1, 2].forEach((n) => { expect(n).toBeGreaterThan(0); }); });`,
        [noAssertion],
      ),
    ).toEqual([]);
  });

  it('accepts an async test with expect', () => {
    expect(
      findings(`it('espera', async () => { await expect(f()).resolves.toBe(1); });`, [
        noAssertion,
      ]),
    ).toEqual([]);
  });

  // An expect inside a comment or a string isn't an assertion: that's why
  // the analysis uses the AST instead of regular expressions.
  it('is not fooled by an expect inside a comment', () => {
    expect(
      findings(`it('finge', () => { /* expect(1).toBe(1) */ const x = 1; });`, [
        noAssertion,
      ]),
    ).toHaveLength(1);
  });

  it('is not fooled by an expect inside a string', () => {
    expect(
      findings(`it('finge', () => { const s = 'expect(1).toBe(1)'; });`, [noAssertion]),
    ).toHaveLength(1);
  });

  it('works with test() as well as it()', () => {
    expect(findings(`test('vacia', () => {});`, [noAssertion])).toHaveLength(1);
  });

  it('reports the correct line', () => {
    const result = findings(`\n\nit('vacia', () => {});`, [noAssertion]);
    expect(result[0]?.line).toBe(3);
  });
});

describe('expectWithoutMatcher', () => {
  it('detects a bare expect()', () => {
    const result = findings(`it('a', () => { expect(valor); });`, [expectWithoutMatcher]);
    expect(result).toHaveLength(1);
    expect(result[0]?.rule).toBe('expect-without-matcher');
  });

  it('accepts expect with a matcher', () => {
    expect(
      findings(`it('a', () => { expect(valor).toBe(1); });`, [expectWithoutMatcher]),
    ).toEqual([]);
  });

  it('accepts expect with a negated matcher', () => {
    expect(
      findings(`it('a', () => { expect(valor).not.toBe(1); });`, [expectWithoutMatcher]),
    ).toEqual([]);
  });
});

describe('tautology', () => {
  it('detects expect(true).toBe(true)', () => {
    const result = findings(`it('a', () => { expect(true).toBe(true); });`, [tautology]);
    expect(result).toHaveLength(1);
    expect(result[0]?.rule).toBe('tautology');
  });

  it.each([
    `expect(1).toBe(1)`,
    `expect('x').toEqual('x')`,
    `expect(null).toStrictEqual(null)`,
  ])('detects %s', (assertion) => {
    expect(findings(`it('a', () => { ${assertion}; });`, [tautology])).toHaveLength(1);
  });

  it('accepts comparing a variable against a literal', () => {
    expect(findings(`it('a', () => { expect(total).toBe(2); });`, [tautology])).toEqual([]);
  });

  it('accepts different literals: that actually can fail', () => {
    expect(findings(`it('a', () => { expect(1).toBe(2); });`, [tautology])).toEqual([]);
  });
});

describe('skippedTest', () => {
  it.each(['it.skip', 'test.skip', 'describe.skip', 'xit', 'xdescribe'])(
    'detects %s',
    (form) => {
      const result = findings(`${form}('algo', () => { expect(1).toBe(2); });`, [
        skippedTest,
      ]);
      expect(result).toHaveLength(1);
      expect(result[0]?.severity).toBe('P3');
    },
  );

  it('accepts an active test', () => {
    expect(
      findings(`it('activa', () => { expect(1).toBe(2); });`, [skippedTest]),
    ).toEqual([]);
  });
});

describe('focusedTest', () => {
  it.each(['it.only', 'describe.only', 'test.only'])('detects %s', (form) => {
    const result = findings(`${form}('algo', () => { expect(1).toBe(2); });`, [
      focusedTest,
    ]);
    expect(result).toHaveLength(1);
    // It's P1: in CI it silences the rest of the suite without warning.
    expect(result[0]?.severity).toBe('P1');
  });

  it('accepts a normal test', () => {
    expect(findings(`it('normal', () => { expect(1).toBe(2); });`, [focusedTest])).toEqual(
      [],
    );
  });
});

describe('all the rules together', () => {
  it('sorts findings by line', () => {
    const result = analyzeSource(
      'x.test.ts',
      `it.only('enfocada', () => { expect(1).toBe(1); });
       it('vacia', () => {});`,
    );

    expect(result.length).toBeGreaterThan(1);
    const lines = result.map((f) => f.line);
    expect([...lines].sort((a, b) => a - b)).toEqual(lines);
  });

  it('reports nothing in a healthy file', () => {
    expect(
      analyzeSource(
        'sano.test.ts',
        `describe('suma', () => {
           it('suma dos numeros', () => {
             expect(sumar(1, 2)).toBe(3);
           });
         });`,
      ),
    ).toEqual([]);
  });

  it('tolerates code with syntax errors without throwing', () => {
    expect(() => analyzeSource('roto.test.ts', `it('a', () => { expect(`)).not.toThrow();
  });
});

describe('uncommon ways of declaring tests', () => {
  it('recognizes it.each with a tagged template', () => {
    const result = findings(
      'it.each`\n  a\n  ${1}\n`("caso $a", () => {});',
      [noAssertion],
    );
    expect(result).toHaveLength(1);
  });

  it('recognizes a test written with function() instead of an arrow', () => {
    expect(
      findings(`it('clasica', function () { const x = 1; });`, [noAssertion]),
    ).toHaveLength(1);
  });

  it('ignores a call with no body, like it.todo', () => {
    // it.todo only carries a title: there's no body to inspect, and the
    // skipped-test rule already covers it.
    expect(findings(`it.todo('pendiente');`, [noAssertion])).toEqual([]);
  });

  it('detects the missing title without breaking', () => {
    const result = findings(`it(nombreDinamico, () => {});`, [noAssertion]);
    expect(result[0]?.message).toContain('(untitled)');
  });
});

describe('missingAwait', () => {
  // The defect: the promise settles after the test has already finished,
  // and the failure is lost or blamed on a different case.
  it.each([
    `expect(login('malo')).rejects.toThrow();`,
    `expect(cargar()).resolves.toBe(1);`,
    `expect(f()).rejects.toThrowError('x');`,
    `expect(f()).resolves.toEqual({ a: 1 });`,
  ])('detects %s without await', (assertion) => {
    const result = findings(`it('a', async () => { ${assertion} });`, [missingAwait]);
    expect(result).toHaveLength(1);
    expect(result[0]?.rule).toBe('missing-await');
    expect(result[0]?.severity).toBe('P1');
  });

  it('accepts the version with await', () => {
    expect(
      findings(`it('a', async () => { await expect(f()).rejects.toThrow(); });`, [
        missingAwait,
      ]),
    ).toEqual([]);
  });

  it('accepts the version with return', () => {
    expect(
      findings(`it('a', () => { return expect(f()).rejects.toThrow(); });`, [missingAwait]),
    ).toEqual([]);
  });

  it('accepts a synchronous assertion with no await', () => {
    expect(
      findings(`it('a', () => { expect(sumar(1, 1)).toBe(2); });`, [missingAwait]),
    ).toEqual([]);
  });

  it('does not flag a promise assigned to a variable', () => {
    // Here the promise is stored, presumably to be awaited later.
    expect(
      findings(`it('a', async () => { const p = expect(f()).rejects.toThrow(); await p; });`, [
        missingAwait,
      ]),
    ).toEqual([]);
  });

  it('names the modifier in the message', () => {
    const result = findings(`it('a', async () => { expect(f()).rejects.toThrow(); });`, [
      missingAwait,
    ]);
    expect(result[0]?.message).toContain('rejects');
  });

  it('detects several in the same test', () => {
    const result = findings(
      `it('a', async () => {
         expect(f()).rejects.toThrow();
         expect(g()).resolves.toBe(1);
       });`,
      [missingAwait],
    );
    expect(result).toHaveLength(2);
  });

  it('does not flag an expect with no async modifier', () => {
    expect(
      findings(`it('a', () => { expect(obj).toHaveProperty('rejects'); });`, [missingAwait]),
    ).toEqual([]);
  });
});

describe('missingAwait in Playwright', () => {
  const IMPORT = `import { expect, test } from '@playwright/test';\n`;

  it.each([
    `expect(page.locator('#boton')).toBeVisible();`,
    `expect(page.getByRole('button')).toBeEnabled();`,
    `expect(page.getByTestId('total')).toHaveText('$0.00');`,
    `expect(page.locator('.fila')).toHaveCount(3);`,
    `expect(page).toHaveURL('/inicio');`,
  ])('detects %s without await', (assertion) => {
    const result = findings(
      `${IMPORT}test('a', async ({ page }) => { ${assertion} });`,
      [missingAwait],
    );
    expect(result).toHaveLength(1);
    expect(result[0]?.rule).toBe('missing-await');
  });

  it('accepts the version with await', () => {
    expect(
      findings(
        `${IMPORT}test('a', async ({ page }) => { await expect(page.locator('#x')).toBeVisible(); });`,
        [missingAwait],
      ),
    ).toEqual([]);
  });

  it('accepts a negated assertion with await', () => {
    expect(
      findings(
        `${IMPORT}test('a', async ({ page }) => { await expect(page.locator('#x')).not.toBeVisible(); });`,
        [missingAwait],
      ),
    ).toEqual([]);
  });

  // Without the Playwright import, toBeVisible is the synchronous matcher
  // from jest-dom or React Native Testing Library: requiring await would be
  // a false positive.
  it('does not flag toBeVisible in a file that does not use Playwright', () => {
    expect(
      findings(`it('a', () => { expect(getByTestId('x')).toBeVisible(); });`, [
        missingAwait,
      ]),
    ).toEqual([]);
  });

  it('still detects .rejects in a Playwright file', () => {
    expect(
      findings(`${IMPORT}test('a', async () => { expect(f()).rejects.toThrow(); });`, [
        missingAwait,
      ]),
    ).toHaveLength(1);
  });

  it('recognizes the Playwright import with a subpath', () => {
    expect(
      findings(
        `import { expect } from '@playwright/test/index';\ntest('a', async ({ page }) => { expect(page.locator('#x')).toBeVisible(); });`,
        [missingAwait],
      ),
    ).toHaveLength(1);
  });

  it('detects expect.soft locator assertions without await in Playwright', () => {
    const result = findings(
      `${IMPORT}test('a', async ({ page }) => { expect.soft(page.locator('#alert')).toBeVisible(); });`,
      [missingAwait],
    );
    expect(result).toHaveLength(1);
    expect(result[0]?.rule).toBe('missing-await');
    expect(result[0]?.message).toContain('toBeVisible');
  });

  it('accepts expect.soft locator assertions with await in Playwright', () => {
    expect(
      findings(
        `${IMPORT}test('a', async ({ page }) => { await expect.soft(page.locator('#alert')).toBeVisible(); });`,
        [missingAwait],
      ),
    ).toEqual([]);
  });

  it('detects expect(...).toPass() retry blocks without await', () => {
    const result = findings(
      `${IMPORT}test('a', async () => {
         expect(async () => {
           expect(await fetchStatus()).toBe(200);
         }).toPass({ timeout: 5000 });
       });`,
      [missingAwait],
    );
    expect(result).toHaveLength(1);
    expect(result[0]?.message).toContain('toPass');
  });

  it('detects expect(...).not.toPass() without await even via custom fixture imports', () => {
    const result = findings(
      `import { test, expect } from './fixtures';
       test('a', async () => {
         expect(async () => {
           expect(await ping()).toBe('pong');
         }).not.toPass();
       });`,
      [missingAwait],
    );
    expect(result).toHaveLength(1);
    expect(result[0]?.message).toContain('toPass');
  });

  it('accepts expect(...).toPass() when awaited', () => {
    expect(
      findings(
        `${IMPORT}test('a', async () => {
           await expect(async () => {
             expect(await fetchStatus()).toBe(200);
           }).toPass();
         });`,
        [missingAwait],
      ),
    ).toEqual([]);
  });
});

describe('missingAwait with expect.poll', () => {
  it.each([
    `expect.poll(() => getStatus()).toBe('ready');`,
    `expect.poll(async () => fetchCount(), { timeout: 3000 }).toBeGreaterThan(0);`,
    `expect.poll(() => items.length).not.toBe(0);`,
  ])('detects %s without await in Vitest or Playwright', (assertion) => {
    const result = findings(`it('polls state', async () => { ${assertion} });`, [missingAwait]);
    expect(result).toHaveLength(1);
    expect(result[0]?.rule).toBe('missing-await');
    expect(result[0]?.severity).toBe('P1');
    expect(result[0]?.message).toContain('expect.poll(...)');
  });

  it('accepts awaited or returned expect.poll assertions', () => {
    expect(
      findings(
        `it('polls state', async () => {
           await expect.poll(() => getStatus()).toBe('ready');
         });
         it('returns poll promise', () => {
           return expect.poll(() => getStatus()).toBe('ready');
         });`,
        [missingAwait],
      ),
    ).toEqual([]);
  });

  it('does not flag synchronous expect.soft assertions in Vitest', () => {
    expect(
      findings(
        `it('soft sync', () => {
           expect.soft(sum(1, 2)).toBe(3);
         });`,
        [missingAwait],
      ),
    ).toEqual([]);
  });
});

describe('noAssertion with other assertion forms', () => {
  // Cypress asserts with .should(), not expect. Without recognizing that,
  // every Cypress test would be reported as defective.
  it('accepts a Cypress test with should', () => {
    expect(
      findings(`it('a', () => { cy.get('#total').should('have.text', '$0.00'); });`, [
        noAssertion,
      ]),
    ).toEqual([]);
  });

  it('accepts the chained and', () => {
    expect(
      findings(`it('a', () => { cy.get('#x').should('exist').and('be.visible'); });`, [
        noAssertion,
      ]),
    ).toEqual([]);
  });

  it('accepts Chai assert', () => {
    expect(
      findings(`it('a', () => { assert.equal(sumar(1, 1), 2); });`, [noAssertion]),
    ).toEqual([]);
  });

  // A Cypress test that only performs actions still verifies nothing.
  it('detects a Cypress test with no assertion at all', () => {
    expect(
      findings(`it('a', () => { cy.visit('/'); cy.get('#boton').click(); });`, [
        noAssertion,
      ]),
    ).toHaveLength(1);
  });
});

describe('assertionInCatch', () => {
  it('detects an assertion inside catch without guard in try block', () => {
    const result = findings(
      `it('fails on invalid input', async () => {
         try {
           await doSomething();
         } catch (err) {
           expect(err).toBeDefined();
         }
       });`,
      [assertionInCatch],
    );

    expect(result).toHaveLength(1);
    expect(result[0]?.rule).toBe('assertion-in-catch');
    expect(result[0]?.severity).toBe('P1');
    expect(result[0]?.hint).toContain('await expect(promise).rejects.toThrow()');
  });

  it('accepts try block protected with expect.unreachable()', () => {
    expect(
      findings(
        `it('fails on invalid input', async () => {
           try {
             await doSomething();
             expect.unreachable();
           } catch (err) {
             expect(err).toBeDefined();
           }
         });`,
        [assertionInCatch],
      ),
    ).toEqual([]);
  });

  it('accepts try block protected with fail() or expect.fail()', () => {
    expect(
      findings(
        `it('fails on invalid input', async () => {
           try {
             await doSomething();
             fail('should have thrown');
           } catch (err) {
             expect(err).toBeDefined();
           }
         });`,
        [assertionInCatch],
      ),
    ).toEqual([]);

    expect(
      findings(
        `it('fails on invalid input', async () => {
           try {
             await doSomething();
             expect.fail();
           } catch (err) {
             expect(err).toBeDefined();
           }
         });`,
        [assertionInCatch],
      ),
    ).toEqual([]);
  });

  it('accepts try block protected with throw', () => {
    expect(
      findings(
        `it('fails on invalid input', async () => {
           try {
             await doSomething();
             throw new Error('should fail');
           } catch (err) {
             expect(err).toBeDefined();
           }
         });`,
        [assertionInCatch],
      ),
    ).toEqual([]);
  });

  it('accepts tests declaring expect.assertions(...) or expect.hasAssertions()', () => {
    expect(
      findings(
        `it('fails on invalid input', async () => {
           expect.assertions(1);
           try {
             await doSomething();
           } catch (err) {
             expect(err).toBeDefined();
           }
         });`,
        [assertionInCatch],
      ),
    ).toEqual([]);

    expect(
      findings(
        `it('fails on invalid input', async () => {
           expect.hasAssertions();
           try {
             await doSomething();
           } catch (err) {
             expect(err).toBeDefined();
           }
         });`,
        [assertionInCatch],
      ),
    ).toEqual([]);
  });

  it('accepts try/catch when catch has no assertions', () => {
    expect(
      findings(
        `it('handles cleanup', async () => {
           try {
             await cleanup();
           } catch (err) {
             console.error(err);
           }
           expect(1).toBe(1);
         });`,
        [assertionInCatch],
      ),
    ).toEqual([]);
  });

  it('detects Chai assert inside catch', () => {
    const result = findings(
      `it('fails on invalid input', async () => {
         try {
           await doSomething();
         } catch (err) {
           assert.isNotNull(err);
         }
       });`,
      [assertionInCatch],
    );

    expect(result).toHaveLength(1);
    expect(result[0]?.rule).toBe('assertion-in-catch');
  });
});

describe('identicalExpression', () => {
  describe('positive cases & copy-paste error hints', () => {
    it('detects identical property access in toBe: expect(user.id).toBe(user.id)', () => {
      const result = findings(
        `it('checks user id', () => {
           expect(user.id).toBe(user.id);
         });`,
        [identicalExpression],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('identical-expression');
      expect(result[0]?.severity).toBe('P1');
      expect(result[0]?.message).toContain('expect(user.id).toBe(user.id)');
      expect(result[0]?.message).toContain('copy-paste error');
      expect(result[0]?.hint).toContain('expect(user.id).toBe(expectedId)');
      expect(result[0]?.hint).toContain('expect(user.id).toBe(expectedUser.id)');
    });

    it('detects identical variable assertion with autofix suggestion: expect(data).toEqual(data)', () => {
      const result = findings(
        `it('checks data', () => {
           expect(data).toEqual(data);
         });`,
        [identicalExpression],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('identical-expression');
      expect(result[0]?.severity).toBe('P1');
      expect(result[0]?.message).toContain('expect(data).toEqual(data)');
      expect(result[0]?.message).toContain('copy-paste error');
      expect(result[0]?.hint).toContain('expect(data).toEqual(expectedData)');
    });

    it('detects identical property on data: expect(data.status).toEqual(data.status)', () => {
      const result = findings(
        `it('checks status', () => {
           expect(data.status).toEqual(data.status);
         });`,
        [identicalExpression],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.hint).toContain('expect(data.status).toEqual(expectedStatus)');
    });

    it('detects identical nested property access in toEqual', () => {
      const result = findings(
        `it('checks data items', () => {
           expect(response.data.items).toEqual(response.data.items);
         });`,
        [identicalExpression],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('identical-expression');
      expect(result[0]?.hint).toContain('expectedItems');
    });

    it('detects identical function call in assertion', () => {
      const result = findings(
        `it('checks calculation', () => {
           expect(calculateTotal()).toStrictEqual(calculateTotal());
         });`,
        [identicalExpression],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('identical-expression');
      expect(result[0]?.hint).toContain('expect(calculateTotal()).toStrictEqual(expectedTotal)');
      expect(result[0]?.hint).toContain("instead of invoking 'calculateTotal()' on both sides");
    });

    it('detects getter function calls: expect(getUser(123)).toEqual(getUser(123))', () => {
      const result = findings(
        `it('checks user fetch', () => {
           expect(getUser(123)).toEqual(getUser(123));
         });`,
        [identicalExpression],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.hint).toContain('expect(getUser(123)).toEqual(expectedUser)');
    });

    it('detects identical variable assertion with actual identifier', () => {
      const result = findings(
        `it('checks variable', () => {
           expect(actual).toBe(actual);
         });`,
        [identicalExpression],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('identical-expression');
      expect(result[0]?.hint).toContain('expect(actual).toBe(expected)');
    });

    it('detects identifier with actual prefix and suggests expected prefix', () => {
      const result = findings(
        `it('checks user', () => {
           expect(actualUser).toEqual(actualUser);
         });`,
        [identicalExpression],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.hint).toContain('expect(actualUser).toEqual(expectedUser)');
    });

    it('detects property access on object with actual prefix', () => {
      const result = findings(
        `it('checks name', () => {
           expect(actualUser.name).toBe(actualUser.name);
         });`,
        [identicalExpression],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.hint).toContain('expect(actualUser.name).toBe(expectedUser.name)');
    });

    it('detects identical array element indexing: expect(items[0]).toBe(items[0])', () => {
      const result = findings(
        `it('checks item', () => {
           expect(items[0]).toBe(items[0]);
         });`,
        [identicalExpression],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('identical-expression');
      expect(result[0]?.hint).toContain('expect(items[0]).toBe(expectedItem)');
    });

    it('detects element access on array with actual prefix', () => {
      const result = findings(
        `it('checks element', () => {
           expect(actualRows[0]).toEqual(actualRows[0]);
         });`,
        [identicalExpression],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.hint).toContain('expect(actualRows[0]).toEqual(expectedRows[0])');
    });

    it('detects identical binary expression: expect(a + b).toBe(a + b)', () => {
      const result = findings(
        `it('checks sum', () => {
           expect(a + b).toBe(a + b);
         });`,
        [identicalExpression],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.hint).toContain('expect(a + b).toBe(expectedResult)');
      expect(result[0]?.hint).toContain('instead of evaluating');
    });

    it('handles parenthesized expressions: expect((user.id)).toBe(user.id)', () => {
      const result = findings(
        `it('checks paren left', () => {
           expect((user.id)).toBe(user.id);
         });`,
        [identicalExpression],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('identical-expression');
    });

    it('handles parenthesized expected expression: expect(user.id).toBe((user.id))', () => {
      const result = findings(
        `it('checks paren right', () => {
           expect(user.id).toBe((user.id));
         });`,
        [identicalExpression],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('identical-expression');
    });

    it('handles multiline formatted identical expressions', () => {
      const result = findings(
        `it('checks multiline', () => {
           expect(user.id).toBe(
             user.id
           );
         });`,
        [identicalExpression],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('identical-expression');
    });

    it('detects async assertion with .resolves: await expect(fetchData()).resolves.toEqual(fetchData())', () => {
      const result = findings(
        `it('checks async resolves', async () => {
           await expect(fetchData()).resolves.toEqual(fetchData());
         });`,
        [identicalExpression],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.message).toContain('expect(fetchData()).resolves.toEqual(fetchData())');
      expect(result[0]?.hint).toContain('expect(fetchData()).resolves.toEqual(expectedData)');
    });

    it('detects async assertion with .rejects: await expect(loadUser()).rejects.toBe(loadUser())', () => {
      const result = findings(
        `it('checks async rejects', async () => {
           await expect(loadUser()).rejects.toBe(loadUser());
         });`,
        [identicalExpression],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.message).toContain('expect(loadUser()).rejects.toBe(loadUser())');
    });

    it('detects Chai assert.equal with copy-paste error explanation and hint', () => {
      const result = findings(
        `it('checks chai equal', () => {
           assert.equal(user.id, user.id);
         });`,
        [identicalExpression],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.message).toContain('assert.equal(user.id, user.id) compares an expression against itself: likely a copy-paste error.');
      expect(result[0]?.hint).toContain('assert.equal(user.id, expectedId)');
    });

    it('detects Chai assert.deepEqual and assert.strictEqual', () => {
      const r1 = findings(
        `it('checks chai deepEqual', () => {
           assert.deepEqual(response.body, response.body);
         });`,
        [identicalExpression],
      );
      expect(r1).toHaveLength(1);
      expect(r1[0]?.message).toContain('assert.deepEqual(response.body, response.body)');

      const r2 = findings(
        `it('checks chai strictEqual', () => {
           assert.strictEqual(data, data);
         });`,
        [identicalExpression],
      );
      expect(r2).toHaveLength(1);
      expect(r2[0]?.hint).toContain('assert.strictEqual(data, expectedData)');
    });
  });

  describe('false positives (valid assertions that should not be flagged)', () => {
    it('ignores comparisons between different variables', () => {
      expect(
        findings(
          `it('checks result', () => {
             expect(actual).toBe(expected);
             expect(result).toEqual(expectedResult);
           });`,
          [identicalExpression],
        ),
      ).toEqual([]);
    });

    it('ignores comparisons between different properties of the same object', () => {
      expect(
        findings(
          `it('checks parent', () => {
             expect(user.id).toBe(user.parentId);
             expect(data.created).not.toBe(data.updated);
           });`,
          [identicalExpression],
        ),
      ).toEqual([]);
    });

    it('ignores comparisons between the same property on different objects', () => {
      expect(
        findings(
          `it('checks users', () => {
             expect(user1.id).toBe(user2.id);
             expect(actualUser.name).toEqual(expectedUser.name);
           });`,
          [identicalExpression],
        ),
      ).toEqual([]);
    });

    it('ignores comparisons between different array indices', () => {
      expect(
        findings(
          `it('checks array indices', () => {
             expect(items[0]).toBe(items[1]);
             expect(matrix[0][1]).toBe(matrix[1][0]);
           });`,
          [identicalExpression],
        ),
      ).toEqual([]);
    });

    it('ignores comparisons between different function arguments or different functions', () => {
      expect(
        findings(
          `it('checks function calls', () => {
             expect(getUser(1)).toEqual(getUser(2));
             expect(calculateTotal(cartA)).toBe(calculateTotal(cartB));
             expect(getActual()).toBe(getExpected());
           });`,
          [identicalExpression],
        ),
      ).toEqual([]);
    });

    it('ignores comparisons between expressions and literals', () => {
      expect(
        findings(
          `it('checks literals', () => {
             expect(user.id).toBe(42);
             expect(data.status).toBe('success');
             expect(items.length).toBe(3);
             expect(isValid).toBe(true);
           });`,
          [identicalExpression],
        ),
      ).toEqual([]);
    });

    it('ignores literals (handled by tautology rule)', () => {
      expect(
        findings(
          `it('checks literals', () => {
             expect(1).toBe(1);
             expect('abc').toEqual('abc');
             expect(true).toBe(true);
             expect(null).toBe(null);
           });`,
          [identicalExpression],
        ),
      ).toEqual([]);
    });

    it('ignores negated comparisons of different values', () => {
      expect(
        findings(
          `it('checks negated', () => {
             expect(user.id).not.toBe(expectedId);
           });`,
          [identicalExpression],
        ),
      ).toEqual([]);
    });

    it('ignores valid Chai assertions', () => {
      expect(
        findings(
          `it('checks chai valid', () => {
             assert.equal(user.id, expectedId);
             assert.strictEqual(actual, expected);
             assert.deepEqual(user, { name: 'Alice' });
           });`,
          [identicalExpression],
        ),
      ).toEqual([]);
    });
  });
});

describe('redundantBooleanAssertion', () => {
  describe('positive cases', () => {
    it('detects expect(a === b).toBe(true) and suggests expect(a).toBe(b)', () => {
      const result = findings(
        `it('checks equality', () => {
           expect(actual === expected).toBe(true);
         });`,
        [redundantBooleanAssertion],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('redundant-boolean-assertion');
      expect(result[0]?.severity).toBe('P2');
      expect(result[0]?.message).toBe('Redundant boolean assertion: expect(actual === expected).toBe(true).');
      expect(result[0]?.hint).toContain('expect(actual).toBe(expected)');
    });

    it('detects expect(a !== b).toBe(true) and suggests expect(a).not.toBe(b)', () => {
      const result = findings(
        `it('checks inequality', () => {
           expect(actual !== expected).toBe(true);
         });`,
        [redundantBooleanAssertion],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('redundant-boolean-assertion');
      expect(result[0]?.severity).toBe('P2');
      expect(result[0]?.hint).toContain('expect(actual).not.toBe(expected)');
    });

    it('detects expect(a === b).toBe(false) and suggests expect(a).not.toBe(b)', () => {
      const result = findings(
        `it('checks equality to false', () => {
           expect(actual === expected).toBe(false);
         });`,
        [redundantBooleanAssertion],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.hint).toContain('expect(actual).not.toBe(expected)');
    });

    it('detects expect(a !== b).toBe(false) and suggests expect(a).toBe(b)', () => {
      const result = findings(
        `it('checks inequality to false', () => {
           expect(actual !== expected).toBe(false);
         });`,
        [redundantBooleanAssertion],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.hint).toContain('expect(actual).toBe(expected)');
    });

    it('detects expect(a == b).toBe(true) and suggests expect(a).toEqual(b)', () => {
      const result = findings(
        `it('checks loose equality', () => {
           expect(actual == expected).toBe(true);
         });`,
        [redundantBooleanAssertion],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.hint).toContain('expect(actual).toEqual(expected)');
    });

    it('detects expect(a != b).toBe(true) and suggests expect(a).not.toEqual(b)', () => {
      const result = findings(
        `it('checks loose inequality', () => {
           expect(actual != expected).toBe(true);
         });`,
        [redundantBooleanAssertion],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.hint).toContain('expect(actual).not.toEqual(expected)');
    });

    it('detects expect(condicion).toBeTruthy() with binary equality', () => {
      const result = findings(
        `it('checks truthy comparison', () => {
           expect(status === 200).toBeTruthy();
         });`,
        [redundantBooleanAssertion],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.hint).toContain('expect(status).toBe(200)');
    });

    it('detects expect(condicion).toBeTruthy() with inequality', () => {
      const result = findings(
        `it('checks truthy inequality', () => {
           expect(user.role !== 'guest').toBeTruthy();
         });`,
        [redundantBooleanAssertion],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.hint).toContain("expect(user.role).not.toBe('guest')");
    });

    it('detects expect(a === b).toBeFalsy() and suggests expect(a).not.toBe(b)', () => {
      const result = findings(
        `it('checks falsy equality', () => {
           expect(actual === expected).toBeFalsy();
         });`,
        [redundantBooleanAssertion],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.hint).toContain('expect(actual).not.toBe(expected)');
    });

    it('detects expect(a !== b).toBeFalsy() and suggests expect(a).toBe(b)', () => {
      const result = findings(
        `it('checks falsy inequality', () => {
           expect(actual !== expected).toBeFalsy();
         });`,
        [redundantBooleanAssertion],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.hint).toContain('expect(actual).toBe(expected)');
    });

    it('detects expect(a === b).toEqual(true)', () => {
      const result = findings(
        `it('checks toEqual(true)', () => {
           expect(actual === expected).toEqual(true);
         });`,
        [redundantBooleanAssertion],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.hint).toContain('expect(actual).toBe(expected)');
    });

    it('detects expect(a === b).toStrictEqual(true)', () => {
      const result = findings(
        `it('checks toStrictEqual(true)', () => {
           expect(actual === expected).toStrictEqual(true);
         });`,
        [redundantBooleanAssertion],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.hint).toContain('expect(actual).toBe(expected)');
    });

    it('detects expect(a === b).not.toBe(true) and suggests expect(a).not.toBe(b)', () => {
      const result = findings(
        `it('checks not.toBe(true)', () => {
           expect(actual === expected).not.toBe(true);
         });`,
        [redundantBooleanAssertion],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.hint).toContain('expect(actual).not.toBe(expected)');
    });

    it('detects expect(a === b).not.toBeTruthy() and suggests expect(a).not.toBe(b)', () => {
      const result = findings(
        `it('checks not.toBeTruthy()', () => {
           expect(actual === expected).not.toBeTruthy();
         });`,
        [redundantBooleanAssertion],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.hint).toContain('expect(actual).not.toBe(expected)');
    });

    it('detects relational comparisons: >, >=, <, <=', () => {
      const r1 = findings(`it('gt', () => { expect(count > 0).toBe(true); });`, [redundantBooleanAssertion]);
      expect(r1[0]?.hint).toContain('expect(count).toBeGreaterThan(0)');

      const r2 = findings(`it('gte', () => { expect(count >= 10).toBe(true); });`, [redundantBooleanAssertion]);
      expect(r2[0]?.hint).toContain('expect(count).toBeGreaterThanOrEqual(10)');

      const r3 = findings(`it('lt', () => { expect(count < 5).toBe(true); });`, [redundantBooleanAssertion]);
      expect(r3[0]?.hint).toContain('expect(count).toBeLessThan(5)');

      const r4 = findings(`it('lte', () => { expect(count <= 100).toBe(true); });`, [redundantBooleanAssertion]);
      expect(r4[0]?.hint).toContain('expect(count).toBeLessThanOrEqual(100)');

      const r5 = findings(`it('gt truthy', () => { expect(total > 0).toBeTruthy(); });`, [redundantBooleanAssertion]);
      expect(r5[0]?.hint).toContain('expect(total).toBeGreaterThan(0)');
    });

    it('detects array/string .includes() calls', () => {
      const r1 = findings(
        `it('includes', () => { expect(items.includes('admin')).toBe(true); });`,
        [redundantBooleanAssertion],
      );
      expect(r1[0]?.hint).toContain("expect(items).toContain('admin')");

      const r2 = findings(
        `it('includes false', () => { expect(items.includes('guest')).toBe(false); });`,
        [redundantBooleanAssertion],
      );
      expect(r2[0]?.hint).toContain("expect(items).not.toContain('guest')");
    });

    it('detects logical negation !cond', () => {
      const r1 = findings(
        `it('negated', () => { expect(!user.isActive).toBe(true); });`,
        [redundantBooleanAssertion],
      );
      expect(r1[0]?.hint).toContain('expect(user.isActive).toBe(false)');

      const r2 = findings(
        `it('negated truthy', () => { expect(!hasPermission).toBeTruthy(); });`,
        [redundantBooleanAssertion],
      );
      expect(r2[0]?.hint).toContain('expect(hasPermission).toBe(false)');
    });

    it('detects Playwright locator boolean checks', () => {
      const r1 = findings(
        `it('locator isVisible', async () => {
           expect(await page.locator('.btn').isVisible()).toBe(true);
         });`,
        [redundantBooleanAssertion],
      );
      expect(r1[0]?.hint).toContain("await expect(page.locator('.btn')).toBeVisible()");

      const r2 = findings(
        `it('locator isEnabled', async () => {
           expect(await submitButton.isEnabled()).toBe(true);
         });`,
        [redundantBooleanAssertion],
      );
      expect(r2[0]?.hint).toContain('await expect(submitButton).toBeEnabled()');
    });

    it('detects instanceof and in operators', () => {
      const r1 = findings(
        `it('instanceof', () => { expect(err instanceof CustomError).toBe(true); });`,
        [redundantBooleanAssertion],
      );
      expect(r1[0]?.hint).toContain('expect(err).toBeInstanceOf(CustomError)');

      const r2 = findings(
        `it('in', () => { expect('id' in user).toBe(true); });`,
        [redundantBooleanAssertion],
      );
      expect(r2[0]?.hint).toContain("expect(user).toHaveProperty('id')");
    });

    it('detects logical operators && and || with appropriate advice', () => {
      const r1 = findings(
        `it('and', () => { expect(isLoaded && isValid).toBe(true); });`,
        [redundantBooleanAssertion],
      );
      expect(r1[0]?.hint).toContain('Split into separate assertions');

      const r2 = findings(
        `it('or', () => { expect(isAdmin || isOwner).toBe(true); });`,
        [redundantBooleanAssertion],
      );
      expect(r2[0]?.hint).toContain('Avoid logical OR in assertions');
    });

    it('handles parenthesized comparisons correctly', () => {
      const result = findings(
        `it('parenthesized', () => { expect((a === b)).toBe(true); });`,
        [redundantBooleanAssertion],
      );
      expect(result).toHaveLength(1);
      expect(result[0]?.hint).toContain('expect(a).toBe(b)');
    });

    it('simplifies comparison against boolean literals', () => {
      const r1 = findings(
        `it('flag true', () => { expect(flag === true).toBe(true); });`,
        [redundantBooleanAssertion],
      );
      expect(r1[0]?.hint).toContain('expect(flag).toBe(true)');

      const r2 = findings(
        `it('flag false', () => { expect(flag === false).toBe(true); });`,
        [redundantBooleanAssertion],
      );
      expect(r2[0]?.hint).toContain('expect(flag).toBe(false)');
    });
  });

  describe('false positives (valid assertions that should not be flagged)', () => {
    it('accepts semantic direct assertions', () => {
      expect(
        findings(
          `it('valid', () => {
             expect(actual).toBe(expected);
             expect(actual).not.toBe(expected);
             expect(items).toEqual(['a', 'b']);
           });`,
          [redundantBooleanAssertion],
        ),
      ).toEqual([]);
    });

    it('accepts checking a boolean variable or property directly with .toBe(true)', () => {
      expect(
        findings(
          `it('valid boolean', () => {
             expect(isValid).toBe(true);
             expect(user.isActive).toBe(true);
             expect(status.hasFinished).toBe(false);
           });`,
          [redundantBooleanAssertion],
        ),
      ).toEqual([]);
    });

    it('accepts checking an object or value directly with .toBeTruthy() or .toBeFalsy()', () => {
      expect(
        findings(
          `it('valid truthy/falsy', () => {
             expect(user).toBeTruthy();
             expect(response.data).toBeTruthy();
             expect(error).toBeFalsy();
             expect(nullValue).toBeFalsy();
           });`,
          [redundantBooleanAssertion],
        ),
      ).toEqual([]);
    });

    it('accepts custom boolean returning functions with .toBe(true)', () => {
      expect(
        findings(
          `it('valid function call', () => {
             expect(isTestFile(file)).toBe(true);
             expect(checkAccess(token)).toBe(false);
           });`,
          [redundantBooleanAssertion],
        ),
      ).toEqual([]);
    });

    it('ignores expect without matcher (handled by expectWithoutMatcher)', () => {
      expect(
        findings(
          `it('no matcher', () => {
             expect(a === b);
           });`,
          [redundantBooleanAssertion],
        ),
      ).toEqual([]);
    });

    it('ignores tautology literals (handled by tautology rule)', () => {
      expect(
        findings(
          `it('tautology', () => {
             expect(true).toBe(true);
             expect(false).toBe(false);
           });`,
          [redundantBooleanAssertion],
        ),
      ).toEqual([]);
    });

    it('ignores numerical or non-boolean assertions', () => {
      expect(
        findings(
          `it('number compare', () => {
             expect(items.length).toBe(3);
             expect(calculateTotal()).toBe(42);
             expect(compare(a, b)).toBe(0);
           });`,
          [redundantBooleanAssertion],
        ),
      ).toEqual([]);
    });
  });
});

describe('floatingTimerAssertion', () => {
  describe('positive cases', () => {
    it.each([
      ['setTimeout', `setTimeout(() => { expect(getCount()).toBe(1); }, 100);`],
      ['setInterval', `setInterval(() => { expect(isReady()).toBe(true); }, 50);`],
      ['setImmediate', `setImmediate(() => { expect(result).toBe('ok'); });`],
      ['requestAnimationFrame', `requestAnimationFrame(() => { expect(frame).toBe(2); });`],
      ['window.setTimeout', `window.setTimeout(() => { expect(state).toBe('open'); }, 10);`],
      ['globalThis.setTimeout', `globalThis.setTimeout(function () { expect(doneFlag).toBe(true); }, 25);`],
      ['process.nextTick', `process.nextTick(() => { expect(flushed).toBe(true); });`],
    ])('detects unawaited assertion inside %s callback', (label, timerCode) => {
      const result = findings(
        `it('checks delayed effect', () => {
           triggerAction();
           ${timerCode}
         });`,
        [floatingTimerAssertion],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('floating-timer-assertion');
      expect(result[0]?.severity).toBe('P1');
      expect(result[0]?.message).toContain(`${label}()`);
      expect(result[0]?.hint).toContain('advanceTimersByTime');
    });

    it('detects Chai and Cypress assertions trapped in floating timers', () => {
      const result = findings(
        `it('checks delayed chai & cypress', () => {
           setTimeout(() => {
             assert.equal(getStatus(), 'ready');
           }, 50);
           setTimeout(() => {
             cy.get('#banner').should('be.visible');
           }, 50);
         });`,
        [floatingTimerAssertion],
      );

      expect(result).toHaveLength(2);
    });

    it('still flags floating timers in async Playwright tests with destructured fixtures', () => {
      const result = findings(
        `test('playwright floating timer', async ({ page }) => {
           await page.goto('/');
           setTimeout(() => {
             expect(page.url()).toContain('/dashboard');
           }, 200);
         });`,
        [floatingTimerAssertion],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('floating-timer-assertion');
    });

    it('reports only the innermost timer when timers are nested', () => {
      const result = findings(
        `it('nested timers', () => {
           setTimeout(() => {
             setTimeout(() => {
               expect(value).toBe(42);
             }, 20);
           }, 50);
         });`,
        [floatingTimerAssertion],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.line).toBe(3);
    });
  });

  describe('safe patterns (no false positives)', () => {
    it('accepts synchronous tests declaring a done completion callback', () => {
      expect(
        findings(
          `it('completes via done callback', (done) => {
             triggerAction();
             setTimeout(() => {
               expect(getCount()).toBe(1);
               done();
             }, 20);
           });`,
          [floatingTimerAssertion],
        ),
      ).toEqual([]);
    });

    it('accepts timers wrapped inside a new Promise executor', () => {
      expect(
        findings(
          `it('awaits promise-wrapped timer', async () => {
             await new Promise<void>((resolve) => {
               setTimeout(() => {
                 expect(getCount()).toBe(1);
                 resolve();
               }, 20);
             });
           });`,
          [floatingTimerAssertion],
        ),
      ).toEqual([]);
    });

    it.each([
      `jest.advanceTimersByTime(100);`,
      `jest.runAllTimers();`,
      `jest.runOnlyPendingTimers();`,
      `vi.advanceTimersByTime(100);`,
      `await vi.advanceTimersByTimeAsync(100);`,
      `vi.runAllTimers();`,
      `clock.tick(100);`,
      `cy.tick(100);`,
    ])('accepts fake timer progression via %s', (runnerCall) => {
      expect(
        findings(
          `it('advances fake timers', async () => {
             setTimeout(() => {
               expect(getCount()).toBe(1);
             }, 100);
             ${runnerCall}
           });`,
          [floatingTimerAssertion],
        ),
      ).toEqual([]);
    });

    it('ignores timer callbacks that perform setup without assertions', () => {
      expect(
        findings(
          `it('uses timer only to emit event', async () => {
             setTimeout(() => {
               emitter.emit('ready', 42);
             }, 10);
             await expect(waitForEvent(emitter, 'ready')).resolves.toBe(42);
           });`,
          [floatingTimerAssertion],
        ),
      ).toEqual([]);
    });
  });
});

describe('vacuousAssertion', () => {
  describe('positive cases', () => {
    it.each([
      `expect({}).toBeTruthy()`,
      `expect({ ok: false }).toBeDefined()`,
      `expect([]).toBeTruthy()`,
      `expect([1, 2]).not.toBeNull()`,
      `expect(() => validateOrder()).toBeTruthy()`,
      `expect(function () { return null; }).not.toBeUndefined()`,
      `expect(typeof response.body).toBeTruthy()`,
      `expect(typeof missingVar).not.toBeUndefined()`,
      `expect(\`order-\${orderId}\`).toBeTruthy()`,
      `expect(\`\${maybeEmpty}\`).toBeDefined()`,
      `expect('ready').toBeTruthy()`,
      `expect(42).not.toBeFalsy()`,
      `expect(/^[a-z]+$/).toBeTruthy()`,
      `expect(false).toBeDefined()`,
      `expect(0).not.toBeNull()`,
      `expect('').not.toBeUndefined()`,
      `expect(({ nested: true })).toBeTruthy()`,
    ])('detects vacuous Jest/Vitest assertion: %s', (assertionExpr) => {
      const result = findings(
        `it('always passes by construction', () => {
           ${assertionExpr};
         });`,
        [vacuousAssertion],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('vacuous-assertion');
      expect(result[0]?.severity).toBe('P1');
      expect(result[0]?.message).toContain(assertionExpr);
      expect(result[0]?.hint).toContain('guaranteed-truthy');
    });

    it.each([
      `assert.isOk({})`,
      `assert.isDefined([])`,
      `assert.isNotNull(() => compute())`,
      `assert.exists('constant')`,
    ])('detects vacuous Chai assertion: %s', (chaiExpr) => {
      const result = findings(
        `it('always passes in Chai', () => {
           ${chaiExpr};
         });`,
        [vacuousAssertion],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('vacuous-assertion');
      expect(result[0]?.severity).toBe('P1');
    });
  });

  describe('safe patterns (no false positives)', () => {
    it('accepts truthiness and existence checks on runtime variables and calls', () => {
      expect(
        findings(
          `it('checks runtime state', () => {
             expect(result).toBeTruthy();
             expect(createSession()).toBeDefined();
             expect(user.token).not.toBeNull();
             expect(items[0]).not.toBeUndefined();
             assert.isOk(response);
             assert.isDefined(config.apiKey);
           });`,
          [vacuousAssertion],
        ),
      ).toEqual([]);
    });

    it('accepts pure dynamic template literal checked for truthiness', () => {
      expect(
        findings(
          `it('can fail when dynamic variable is empty string', () => {
             expect(\`\${dynamicToken}\`).toBeTruthy();
           });`,
          [vacuousAssertion],
        ),
      ).toEqual([]);
    });

    it('does not flag falsy primitives checked for truthiness (they fail at runtime)', () => {
      expect(
        findings(
          `it('fails rather than passing vacuously', () => {
             expect(false).toBeTruthy();
             expect(0).toBeTruthy();
             expect('').toBeTruthy();
             expect(0).not.toBeFalsy();
           });`,
          [vacuousAssertion],
        ),
      ).toEqual([]);
    });

    it('accepts structural matchers and throw assertions on literals and callbacks', () => {
      expect(
        findings(
          `it('uses structural or exception matchers', () => {
             expect({}).toEqual({});
             expect([]).toHaveLength(0);
             expect(() => parsePayload('')).toThrow();
             expect(typeof value).toBe('string');
           });`,
          [vacuousAssertion],
        ),
      ).toEqual([]);
    });
  });
});

describe('duplicateTestTitle', () => {
  describe('positive cases', () => {
    it('detects duplicate it() titles within the same describe block', () => {
      const result = findings(
        `describe('cart', () => {
           it('calculates total', () => { expect(total(1, 2)).toBe(3); });
           it('applies discount', () => { expect(discount(10)).toBe(8); });
           it('calculates total', () => { expect(total(2, 3)).toBe(5); });
         });`,
        [duplicateTestTitle],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('duplicate-test-title');
      expect(result[0]?.severity).toBe('P2');
      expect(result[0]?.line).toBe(4);
      expect(result[0]?.message).toContain('"calculates total"');
      expect(result[0]?.message).toContain('first defined on line 2');
    });

    it('detects collision between it() and test() sharing a title in top-level scope', () => {
      const result = findings(
        `it('authenticates user', () => { expect(login()).toBe(true); });
         test('authenticates user', () => { expect(relogin()).toBe(true); });`,
        [duplicateTestTitle],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.line).toBe(2);
      expect(result[0]?.message).toContain('first defined on line 1');
    });

    it('detects duplicate describe() suite titles in the same parent scope', () => {
      const result = findings(
        `describe('payments', () => {
           it('charges card', () => { expect(charge()).toBe('ok'); });
         });
         describe('payments', () => {
           it('refunds card', () => { expect(refund()).toBe('ok'); });
         });`,
        [duplicateTestTitle],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('duplicate-test-title');
      expect(result[0]?.severity).toBe('P2');
      expect(result[0]?.line).toBe(4);
      expect(result[0]?.message).toContain('Duplicate suite title "payments"');
    });

    it('detects duplicate it.each template titles in the same suite', () => {
      const result = findings(
        `describe('validators', () => {
           it.each(['a', 'b'])('accepts %s', (v) => { expect(isValid(v)).toBe(true); });
           it.each(['c', 'd'])('accepts %s', (v) => { expect(isValid(v)).toBe(true); });
         });`,
        [duplicateTestTitle],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.line).toBe(3);
    });
  });

  describe('safe patterns (no false positives)', () => {
    it('allows identical test titles in distinct sibling or nested describe blocks', () => {
      expect(
        findings(
          `describe('API', () => {
             describe('GET /orders', () => {
               it('returns 200', () => { expect(getStatus()).toBe(200); });
             });
             describe('POST /orders', () => {
               it('returns 200', () => { expect(postStatus()).toBe(200); });
             });
           });`,
          [duplicateTestTitle],
        ),
      ).toEqual([]);
    });

    it('does not collide suite title with a nested test of the same name', () => {
      expect(
        findings(
          `describe('parseArgs', () => {
             it('parseArgs', () => { expect(parseArgs([])).toBeDefined(); });
           });`,
          [duplicateTestTitle],
        ),
      ).toEqual([]);
    });

    it('ignores dynamic interpolated template titles and mutually exclusive if/else branches', () => {
      expect(
        findings(
          `describe('platform behavior', () => {
             for (const id of [1, 2]) {
               it(\`processes item \${id}\`, () => { expect(processItem(id)).toBe(true); });
             }
             if (process.platform === 'win32') {
               it('normalizes separators', () => { expect(norm('a\\\\b')).toBe('a/b'); });
             } else {
               it('normalizes separators', () => { expect(norm('a/b')).toBe('a/b'); });
             }
           });`,
          [duplicateTestTitle],
        ),
      ).toEqual([]);
    });
  });

  describe('mockWithoutAssertion', () => {
    it('detects jest.spyOn when no assertion verifies it', () => {
      const result = findings(
        `it('fetches data', () => {
           const fetchSpy = jest.spyOn(api, 'fetch');
           fetchData();
           expect(state.loaded).toBe(true);
         });`,
        [mockWithoutAssertion],
      );
      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('mock-without-assertion');
      expect(result[0]?.severity).toBe('P2');
      expect(result[0]?.message).toContain('fetchSpy');
      expect(result[0]?.message).toContain('jest.spyOn');
    });

    it('detects vi.spyOn when unasserted', () => {
      const result = findings(
        `it('sends email', () => {
           const emailSpy = vi.spyOn(mailer, 'send');
           triggerNotification();
           expect(result.status).toBe('ok');
         });`,
        [mockWithoutAssertion],
      );
      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('mock-without-assertion');
    });

    it('detects jest.fn named mock or spy without assertion', () => {
      const result = findings(
        `it('handles callback', () => {
           const callbackSpy = jest.fn();
           runAction(callbackSpy);
           expect(isDone()).toBe(true);
         });`,
        [mockWithoutAssertion],
      );
      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('mock-without-assertion');
    });

    it('accepts spy verified via expect(spy).toHaveBeenCalled()', () => {
      expect(
        findings(
          `it('fetches data', () => {
             const fetchSpy = jest.spyOn(api, 'fetch');
             fetchData();
             expect(fetchSpy).toHaveBeenCalled();
           });`,
          [mockWithoutAssertion],
        ),
      ).toEqual([]);
    });

    it('accepts spy verified via expect(spy).toHaveBeenCalledWith(...)', () => {
      expect(
        findings(
          `it('dispatches event', () => {
             const dispatchSpy = jest.spyOn(bus, 'emit');
             bus.emit('event', 123);
             expect(dispatchSpy).toHaveBeenCalledWith('event', 123);
           });`,
          [mockWithoutAssertion],
        ),
      ).toEqual([]);
    });

    it('accepts mock verified via property access in expect', () => {
      expect(
        findings(
          `it('tracks count', () => {
             const counterMock = jest.fn();
             counterMock();
             expect(counterMock.mock.calls.length).toBe(1);
           });`,
          [mockWithoutAssertion],
        ),
      ).toEqual([]);
    });

    it('ignores dummy handler not named spy or mock', () => {
      expect(
        findings(
          `it('renders button with noop', () => {
             const onClick = jest.fn();
             renderButton({ onClick });
             expect(buttonIsVisible()).toBe(true);
           });`,
          [mockWithoutAssertion],
        ),
      ).toEqual([]);
    });
  });

  describe('uninvokedMatcher', () => {
    it('detects expect(x).toBeDefined referenced without parentheses', () => {
      const result = findings(
        `it('checks user exists', () => {
           const user = getUser();
           expect(user).toBeDefined;
         });`,
        [uninvokedMatcher],
      );
      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('uninvoked-matcher');
      expect(result[0]?.severity).toBe('P1');
      expect(result[0]?.message).toContain('.toBeDefined');
      expect(result[0]?.hint).toContain('expect(...).toBeDefined()');
    });

    it('detects expect(x).toBeTruthy without call', () => {
      const result = findings(
        `it('validates active state', () => {
           expect(isActive).toBeTruthy;
         });`,
        [uninvokedMatcher],
      );
      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('uninvoked-matcher');
      expect(result[0]?.message).toContain('.toBeTruthy');
    });

    it('detects expect(x).not.toBeNull without call', () => {
      const result = findings(
        `it('checks not null', () => {
           expect(result).not.toBeNull;
         });`,
        [uninvokedMatcher],
      );
      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('uninvoked-matcher');
      expect(result[0]?.message).toContain('.toBeNull');
    });

    it('detects expect(p).resolves.toBeDefined without call', () => {
      const result = findings(
        `it('checks async resolution', async () => {
           await expect(fetchData()).resolves.toBeDefined;
         });`,
        [uninvokedMatcher],
      );
      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('uninvoked-matcher');
      expect(result[0]?.message).toContain('.toBeDefined');
    });

    it('detects dangling modifier expect(x).not', () => {
      const result = findings(
        `it('has dangling not', () => {
           expect(value).not;
         });`,
        [uninvokedMatcher],
      );
      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('uninvoked-matcher');
      expect(result[0]?.message).toContain('.not');
    });

    it('allows properly invoked matchers', () => {
      expect(
        findings(
          `it('properly asserts', () => {
             expect(user).toBeDefined();
             expect(flag).toBeTruthy();
             expect(result).not.toBeNull();
           });`,
          [uninvokedMatcher],
        ),
      ).toEqual([]);
    });

    it('ignores unrelated property access', () => {
      expect(
        findings(
          `it('reads object property', () => {
             const val = state.toBeDefined;
             expect(val).toBe(true);
           });`,
          [uninvokedMatcher],
        ),
      ).toEqual([]);
    });

    it('does not confuse Chai assertions with uninvoked Jest matchers', () => {
      expect(
        findings(
          `it('uses Chai property assertions', () => {
             expect(status).to.be.true;
             expect(item).to.exist;
           });`,
          [uninvokedMatcher],
        ),
      ).toEqual([]);
    });
  });

  describe('conditionalAssertion', () => {
    it('detects expect inside an if statement', () => {
      const result = findings(
        `it('conditionally verifies', () => {
           const items = getItems();
           if (items.length > 0) {
             expect(items[0]).toBe('first');
           }
         });`,
        [conditionalAssertion],
      );
      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('conditional-assertion');
      expect(result[0]?.severity).toBe('P2');
      expect(result[0]?.message).toContain('an if statement');
      expect(result[0]?.hint).toContain('expect.hasAssertions()');
    });

    it('detects expect inside an else block', () => {
      const result = findings(
        `it('verifies in else branch', () => {
           if (status === 'loading') {
             doSomething();
           } else {
             expect(loaded).toBe(true);
           }
         });`,
        [conditionalAssertion],
      );
      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('conditional-assertion');
      expect(result[0]?.message).toContain('an if statement');
    });

    it('detects expect inside a loop', () => {
      const result = findings(
        `it('verifies all elements in loop', () => {
           for (const item of items) {
             expect(item.valid).toBe(true);
           }
         });`,
        [conditionalAssertion],
      );
      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('conditional-assertion');
      expect(result[0]?.message).toContain('a loop');
    });

    it('detects expect inside a while loop', () => {
      const result = findings(
        `it('verifies while conditions', () => {
           while (cursor.hasNext()) {
             expect(cursor.next()).toBeDefined();
           }
         });`,
        [conditionalAssertion],
      );
      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('conditional-assertion');
      expect(result[0]?.message).toContain('a loop');
    });

    it('detects expect inside a switch statement', () => {
      const result = findings(
        `it('verifies via switch', () => {
           switch (type) {
             case 'admin':
               expect(role).toBe('admin');
               break;
           }
         });`,
        [conditionalAssertion],
      );
      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('conditional-assertion');
      expect(result[0]?.message).toContain('a switch statement');
    });

    it('detects expect inside ternary conditional expression', () => {
      const result = findings(
        `it('verifies via ternary', () => {
           isReady ? expect(val).toBe(1) : expect(val).toBe(0);
         });`,
        [conditionalAssertion],
      );
      expect(result).toHaveLength(2);
      expect(result[0]?.rule).toBe('conditional-assertion');
      expect(result[0]?.message).toContain('a conditional expression');
    });

    it('accepts conditional assertion when expect.hasAssertions() is declared', () => {
      expect(
        findings(
          `it('guarded conditional assertion', () => {
             expect.hasAssertions();
             if (items.length > 0) {
               expect(items[0]).toBe('ready');
             }
           });`,
          [conditionalAssertion],
        ),
      ).toEqual([]);
    });

    it('accepts conditional assertion when expect.assertions(N) is declared', () => {
      expect(
        findings(
          `it('planned conditional assertion count', () => {
             expect.assertions(1);
             if (condition) {
               expect(value).toBe(true);
             }
           });`,
          [conditionalAssertion],
        ),
      ).toEqual([]);
    });

    it('accepts unconditional top-level assertions', () => {
      expect(
        findings(
          `it('verifies directly', () => {
             const user = getUser();
             expect(user.name).toBe('Eduardo');
           });`,
          [conditionalAssertion],
        ),
      ).toEqual([]);
    });
  });

  describe('referenceEqualityOnLiteral', () => {
    it('flags expect(x).toBe({}) with an object literal', () => {
      const result = findings(
        `it('compares object reference', () => {
           expect(result).toBe({ status: 'ok' });
         });`,
        [referenceEqualityOnLiteral],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('reference-equality-on-literal');
      expect(result[0]?.severity).toBe('P1');
      expect(result[0]?.message).toContain('Impossible reference check');
      expect(result[0]?.hint).toContain('.toEqual()');
    });

    it('flags expect(x).toBe([]) with an array literal', () => {
      const result = findings(
        `it('compares array reference', () => {
           expect(items).toBe([1, 2]);
         });`,
        [referenceEqualityOnLiteral],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('reference-equality-on-literal');
      expect(result[0]?.message).toContain('an array literal');
    });

    it('flags tautological expect(x).not.toBe({})', () => {
      const result = findings(
        `it('tautological negative check', () => {
           expect(config).not.toBe({ active: true });
         });`,
        [referenceEqualityOnLiteral],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('reference-equality-on-literal');
      expect(result[0]?.message).toContain('Tautological reference check');
    });

    it('accepts .toEqual() and .toStrictEqual() with literals', () => {
      expect(
        findings(
          `it('valid deep equality', () => {
             expect(result).toEqual({ status: 'ok' });
             expect(items).toStrictEqual([1, 2]);
           });`,
          [referenceEqualityOnLiteral],
        ),
      ).toEqual([]);
    });

    it('accepts .toBe() with primitive literals or reference identifiers', () => {
      expect(
        findings(
          `it('valid primitive or variable check', () => {
             expect(count).toBe(42);
             expect(name).toBe('Alice');
             expect(instance).toBe(expectedInstance);
           });`,
          [referenceEqualityOnLiteral],
        ),
      ).toEqual([]);
    });
  });

  describe('unreturnedPromiseAssertion', () => {
    it('flags unreturned promise chain with assertions in synchronous test', () => {
      const result = findings(
        `it('unreturned promise test', () => {
           fetchData().then((data) => {
             expect(data.value).toBe(100);
           });
         });`,
        [unreturnedPromiseAssertion],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('unreturned-promise-assertion');
      expect(result[0]?.severity).toBe('P1');
      expect(result[0]?.message).toContain('unreturned promise test');
      expect(result[0]?.hint).toContain('async');
    });

    it('accepts returned promise in synchronous test', () => {
      expect(
        findings(
          `it('returned promise test', () => {
             return fetchData().then((data) => {
               expect(data.value).toBe(100);
             });
           });`,
          [unreturnedPromiseAssertion],
        ),
      ).toEqual([]);
    });

    it('accepts concise arrow body with implicit return', () => {
      expect(
        findings(
          `it('implicit return', () =>
             fetchData().then((data) => {
               expect(data.value).toBe(100);
             })
           );`,
          [unreturnedPromiseAssertion],
        ),
      ).toEqual([]);
    });

    it('accepts async test functions', () => {
      expect(
        findings(
          `it('async test', async () => {
             await fetchData().then((data) => {
               expect(data.value).toBe(100);
             });
           });`,
          [unreturnedPromiseAssertion],
        ),
      ).toEqual([]);
    });

    it('accepts test with done callback parameter', () => {
      expect(
        findings(
          `it('callback test', (done) => {
             fetchData().then((data) => {
               expect(data.value).toBe(100);
               done();
             });
           });`,
          [unreturnedPromiseAssertion],
        ),
      ).toEqual([]);
    });
  });
});

describe('swallowedAssertionError', () => {
  describe('positive cases', () => {
    it('flags empty catch block swallowing an assertion inside try', () => {
      const result = findings(
        `it('checks response', async () => {
           try {
             const res = await fetchData();
             expect(res.status).toBe(200);
           } catch {}
         });`,
        [swallowedAssertionError],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('swallowed-assertion-error');
      expect(result[0]?.severity).toBe('P1');
      expect(result[0]?.message).toContain('swallows AssertionError');
      expect(result[0]?.hint).toContain('rethrow');
    });

    it('flags catch block that only logs the error after a try assertion', () => {
      const result = findings(
        `it('logs failure silently', () => {
           try {
             expect(computeTotal()).toBe(100);
           } catch (err) {
             console.error(err);
           }
         });`,
        [swallowedAssertionError],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('swallowed-assertion-error');
      expect(result[0]?.severity).toBe('P1');
    });

    it('flags Chai assert.* and Cypress .should() swallowed by catch', () => {
      const result = findings(
        `it('swallows chai and cypress', () => {
           try {
             assert.equal(actual, 42);
           } catch (e) {
             logError(e);
           }
           try {
             cy.get('#banner').should('be.visible');
           } catch {
             cleanup();
           }
         });`,
        [swallowedAssertionError],
      );

      expect(result).toHaveLength(2);
      expect(result[0]?.rule).toBe('swallowed-assertion-error');
      expect(result[1]?.rule).toBe('swallowed-assertion-error');
    });

    it('flags callback test calling bare done() with no error argument in catch', () => {
      const result = findings(
        `it('swallows via bare done()', (done) => {
           try {
             expect(getValue()).toBe('ok');
             done();
           } catch (err) {
             done();
           }
         });`,
        [swallowedAssertionError],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('swallowed-assertion-error');
    });

    it('flags outer catch when inner catch rethrows assertion error', () => {
      const result = findings(
        `it('nested rethrow then swallow', () => {
           try {
             try {
               expect(getStatus()).toBe('ok');
             } catch (innerErr) {
               throw innerErr;
             }
           } catch (outerErr) {
             console.warn(outerErr);
           }
         });`,
        [swallowedAssertionError],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('swallowed-assertion-error');
    });

    it('reports only inner catch without double-reporting outer catch when inner swallows', () => {
      const result = findings(
        `it('nested swallow reports once', () => {
           try {
             try {
               expect(getStatus()).toBe('ok');
             } catch (innerErr) {
               console.warn(innerErr);
             } finally {
               release();
             }
           } catch (outerErr) {
             console.warn(outerErr);
           }
         });`,
        [swallowedAssertionError],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('swallowed-assertion-error');
      expect(result[0]?.line).toBe(5);
    });

    it('flags chained .catch(() => {}) on async expect(...).resolves / .rejects', () => {
      const result = findings(
        `it('swallows async expect', async () => {
           await expect(fetchData()).resolves.toBe(200).catch(() => {});
           await expect(badCall()).rejects.toThrow('err').catch(function (e) {
             console.error(e);
           });
         });`,
        [swallowedAssertionError],
      );

      expect(result).toHaveLength(2);
      expect(result[0]?.rule).toBe('swallowed-assertion-error');
      expect(result[0]?.message).toContain('Chained .catch()');
      expect(result[1]?.rule).toBe('swallowed-assertion-error');
    });

    it('flags chained .catch(() => {}) on Playwright async locator assertion', () => {
      const result = findings(
        `import { expect, test } from '@playwright/test';
         test('hides locator failure', async ({ page }) => {
           await expect(page.getByText('Done')).toBeVisible().catch(() => {});
         });`,
        [swallowedAssertionError],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('swallowed-assertion-error');
    });

    it('flags .catch() swallowing assertions inside a preceding .then() chain', () => {
      const result = findings(
        `it('swallows promise then assertion', async () => {
           await fetchData()
             .then((data) => {
               expect(data.ok).toBe(true);
             })
             .catch((err) => {
               console.error(err);
             });
         });`,
        [swallowedAssertionError],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('swallowed-assertion-error');
      expect(result[0]?.message).toContain('Chained .catch()');
    });
  });

  describe('safe patterns (no false positives)', () => {
    it('accepts catch block that rethrows the error', () => {
      expect(
        findings(
          `it('logs and rethrows', () => {
             try {
               expect(getValue()).toBe(1);
             } catch (err) {
               console.error(err);
               throw err;
             }
           });`,
          [swallowedAssertionError],
        ),
      ).toEqual([]);
    });

    it('accepts catch block with fail(), expect.unreachable(), or assert.fail()', () => {
      expect(
        findings(
          `it('fails explicitly in catch', () => {
             try {
               expect(a).toBe(1);
             } catch {
               fail('unexpected failure');
             }
             try {
               expect(b).toBe(2);
             } catch {
               expect.unreachable();
             }
             try {
               expect(c).toBe(3);
             } catch {
               assert.fail('boom');
             }
           });`,
          [swallowedAssertionError],
        ),
      ).toEqual([]);
    });

    it('accepts callback test forwarding error via done(err) or done.fail(err)', () => {
      expect(
        findings(
          `it('forwards via done(err)', (done) => {
             try {
               expect(getValue()).toBe('ok');
               done();
             } catch (err) {
               done(err);
             }
           });
           it('forwards via done.fail', (done) => {
             try {
               expect(getValue()).toBe('ok');
               done();
             } catch (err) {
               done.fail(err);
             }
           });`,
          [swallowedAssertionError],
        ),
      ).toEqual([]);
    });

    it('accepts catch block or .catch() returning Promise.reject(err)', () => {
      expect(
        findings(
          `it('propagates rejection', async () => {
             try {
               expect(await getValue()).toBe(1);
             } catch (err) {
               return Promise.reject(err);
             }
           });
           it('propagates chained rejection', async () => {
             await expect(fetchData()).resolves.toBe(200).catch((err) => (Promise.reject(err)));
           });`,
          [swallowedAssertionError],
        ),
      ).toEqual([]);
    });

    it('does not overlap with assertionInCatch when catch contains its own assertion', () => {
      expect(
        findings(
          `it('asserts in catch', () => {
             try {
               expect(step()).toBe(true);
             } catch (err) {
               expect(err).toBeInstanceOf(CustomError);
             }
           });`,
          [swallowedAssertionError],
        ),
      ).toEqual([]);
    });

    it('accepts try/finally without catch and try/catch without assertions', () => {
      expect(
        findings(
          `it('uses try/finally and cleanup try/catch', () => {
             try {
               expect(getValue()).toBe(1);
             } finally {
               cleanup();
             }
             try {
               expect.hasAssertions();
               removeTempFile();
             } catch {
               // ignore missing file
             }
           });`,
          [swallowedAssertionError],
        ),
      ).toEqual([]);
    });

    it('ignores nested function or class declarations inside try block', () => {
      expect(
        findings(
          `it('declares helper inside try', () => {
             try {
               function helper() {
                 expect(1).toBe(2);
               }
               class Checker {
                 verify() {
                   expect(1).toBe(2);
                 }
               }
               doSetup();
             } catch {
               // ignore setup error
             }
           });`,
          [swallowedAssertionError],
        ),
      ).toEqual([]);
    });

    it('ignores .catch() with rethrow, non-function handler, bare .catch(), or non-assertion .then()', () => {
      expect(
        findings(
          `it('safe promise chains', async () => {
             await expect(fetchData()).resolves.toBe(200).catch((err) => {
               throw err;
             });
             await expect(fetchData()).resolves.toBe(200).catch(rethrowHelper);
             await expect(fetchData()).resolves.toBe(200).catch();
             await fetchData().then((d) => transform(d)).catch(() => null);
           });`,
          [swallowedAssertionError],
        ),
      ).toEqual([]);
    });

    it('ignores throw nested inside inner arrow function when evaluating outer nested try', () => {
      const result = findings(
        `it('inner catch defines non-throwing handler with nested fn throw', () => {
           try {
             try {
               expect(getStatus()).toBe('ok');
             } catch {
               const helper = () => {
                 throw new Error('deferred');
               };
               void helper;
             }
           } catch {
             console.log('outer');
           }
         });`,
        [swallowedAssertionError],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.line).toBe(5);
    });
  });
});

describe('asyncCallbackInSyncIterator', () => {
  describe('positive cases', () => {
    it('flags async arrow callback with assertions inside .forEach()', () => {
      const result = findings(
        `it('checks all users', async () => {
           users.forEach(async (user) => {
             const profile = await fetchProfile(user.id);
             expect(profile.active).toBe(true);
           });
         });`,
        [asyncCallbackInSyncIterator],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('async-callback-in-sync-iterator');
      expect(result[0]?.severity).toBe('P1');
      expect(result[0]?.message).toContain('.forEach()');
      expect(result[0]?.hint).toContain('Promise.all');
    });

    it('flags awaited .forEach(async ...) and async function expression callbacks', () => {
      const result = findings(
        `it('awaits forEach mistakenly', async () => {
           await items.forEach(async function (item) {
             expect(await validate(item)).toBe(true);
           });
         });`,
        [asyncCallbackInSyncIterator],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('async-callback-in-sync-iterator');
    });

    it.each(['filter', 'some', 'every', 'find', 'findIndex', 'findLast', 'findLastIndex'])(
      'flags async callback with assertions inside .%s()',
      (method) => {
        const result = findings(
          `it('uses sync predicate ${method}', async () => {
             items.${method}(async (item) => {
               expect(await check(item)).toBe(true);
               return true;
             });
           });`,
          [asyncCallbackInSyncIterator],
        );

        expect(result).toHaveLength(1);
        expect(result[0]?.rule).toBe('async-callback-in-sync-iterator');
        expect(result[0]?.message).toContain(`.${method}()`);
      },
    );

    it('flags discarded .map(async ...) and void .flatMap(async ...)', () => {
      const result = findings(
        `it('discards promise array', async () => {
           items.map(async (item) => {
             expect(await check(item)).toBe(true);
           });
           void items.flatMap(async (item) => {
             expect(await check(item)).toBe(true);
           });
         });`,
        [asyncCallbackInSyncIterator],
      );

      expect(result).toHaveLength(2);
      expect(result[0]?.rule).toBe('async-callback-in-sync-iterator');
      expect(result[0]?.message).toContain('.map()');
      expect(result[1]?.message).toContain('.flatMap()');
    });

    it('flags directly awaited await items.map(async ...) without Promise.all', () => {
      const result = findings(
        `it('directly awaits promise array', async () => {
           await (items.map(async (item) => {
             expect(await check(item)).toBe(true);
           }));
         });`,
        [asyncCallbackInSyncIterator],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('async-callback-in-sync-iterator');
      expect(result[0]?.message).toContain('Promise.all()');
    });
  });

  describe('safe patterns (no false positives)', () => {
    it('accepts synchronous callbacks in .forEach(), .filter(), and .map()', () => {
      expect(
        findings(
          `it('sync iterators', () => {
             items.forEach((item) => {
               expect(item.id).toBeDefined();
             });
             items.filter((item) => {
               expect(item.active).toBe(true);
               return item.active;
             });
           });`,
          [asyncCallbackInSyncIterator],
        ),
      ).toEqual([]);
    });

    it('accepts .map(async ...) and .flatMap(async ...) collected into Promise.all()', () => {
      expect(
        findings(
          `it('awaits Promise.all properly', async () => {
             await Promise.all(
               items.map(async (item) => {
                 expect(await check(item)).toBe(true);
               }),
             );
             const tasks = items.flatMap(async (item) => {
               expect(await check(item)).toBe(true);
             });
             await Promise.all(tasks);
           });`,
          [asyncCallbackInSyncIterator],
        ),
      ).toEqual([]);
    });

    it('accepts sequential async .reduce() chains and async iterators without assertions', () => {
      expect(
        findings(
          `it('sequential reduce and side-effect forEach', async () => {
             await items.reduce(async (prev, item) => {
               await prev;
               expect(await check(item)).toBe(true);
             }, Promise.resolve());
             items.forEach(async (item) => {
               await logAudit(item);
             });
           });`,
          [asyncCallbackInSyncIterator],
        ),
      ).toEqual([]);
    });
  });
});

describe('nonDeterministicTestInput', () => {
  describe('positive cases', () => {
    it('flags unmocked Math.random() in expect actual or matcher argument', () => {
      const result = findings(
        `it('generates score', () => {
           expect(Math.random()).toBeLessThan(1);
           expect(score).toBeGreaterThan(Math.random());
         });`,
        [nonDeterministicTestInput],
      );

      expect(result).toHaveLength(2);
      expect(result[0]?.rule).toBe('non-deterministic-test-input');
      expect(result[0]?.severity).toBe('P2');
      expect(result[0]?.message).toContain('Math.random()');
      expect(result[0]?.hint).toContain('spyOn(Math, "random")');
    });

    it('flags unmocked Date.now() and new Date() without arguments in expect and assert.*', () => {
      const result = findings(
        `test('checks timestamps', () => {
           expect(item.createdAt).toBe(Date.now());
           expect(new Date().getFullYear()).toBe(2026);
           assert.isAbove(Date.now(), start);
           assert.equal(record.year, new Date().getFullYear());
         });`,
        [nonDeterministicTestInput],
      );

      expect(result).toHaveLength(4);
      expect(result[0]?.message).toContain('Date.now()');
      expect(result[1]?.message).toContain('new Date()');
      expect(result[2]?.message).toContain('Date.now()');
      expect(result[3]?.message).toContain('new Date()');
      expect(result[0]?.hint).toContain('useFakeTimers()');
    });

    it('flags globalThis variants, expect.poll, async resolves, and combined clock+random', () => {
      const result = findings(
        `it('combines non-deterministic sources', async () => {
           expect(globalThis.Date.now() + globalThis.Math.random()).toBeGreaterThan(0);
           await expect.poll(() => new globalThis.Date().getTime()).toBeGreaterThan(0);
           await expect(fetchToken(Date.now())).resolves.toBeDefined();
         });`,
        [nonDeterministicTestInput],
      );

      expect(result).toHaveLength(3);
      expect(result[0]?.message).toContain('Date.now()');
      expect(result[0]?.message).toContain('Math.random()');
      expect(result[0]?.hint).toContain('useFakeTimers()');
      expect(result[0]?.hint).toContain('spyOn(Math, "random")');
      expect(result[1]?.message).toContain('new Date()');
      expect(result[2]?.message).toContain('Date.now()');
    });

    it('does not leak mocks across sibling tests or suppress mismatched mock kinds', () => {
      const result = findings(
        `describe('isolated tests', () => {
           afterEach(() => {
             jest.useRealTimers();
           });

           it('mocks clock locally', () => {
             jest.useFakeTimers();
             expect(Date.now()).toBe(0);
           });

           it('forgets to mock clock and mixes random', () => {
             jest.spyOn(Date, 'now').mockReturnValue(100);
             expect(new Date().getTime()).toBe(100);
             expect(Math.random()).toBeGreaterThan(0);
           });

           it('is completely unmocked', () => {
             expect(Date.now()).toBeGreaterThan(0);
           });
         });`,
        [nonDeterministicTestInput],
      );

      expect(result).toHaveLength(3);
      expect(result[0]?.message).toContain('new Date()');
      expect(result[1]?.message).toContain('Math.random()');
      expect(result[2]?.message).toContain('Date.now()');
    });
  });

  describe('safe patterns (no false positives)', () => {
    it('accepts clock assertions when fake timers or setSystemTime are configured in test or suite', () => {
      expect(
        findings(
          `describe('with jest fake timers', () => {
             beforeEach(() => {
               jest.useFakeTimers();
               jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
             });

             it('checks Date.now and new Date', () => {
               expect(Date.now()).toBe(1767225600000);
               expect(new Date().getUTCFullYear()).toBe(2026);
             });
           });

           describe('with vitest and bun setSystemTime', () => {
             beforeAll(() => {
               vi.useFakeTimers();
             });

             it('checks nested suite', () => {
               expect(Date.now()).toBeGreaterThan(0);
             });
           });

           it('uses inline setSystemTime and global Date spy', () => {
             setSystemTime(1700000000000);
             expect(new Date().getTime()).toBe(1700000000000);
           });

           it('spies on Date.now or globalThis.Date directly', () => {
             jest.spyOn(Date, 'now').mockReturnValue(42);
             expect(Date.now()).toBe(42);
           });`,
          [nonDeterministicTestInput],
        ),
      ).toEqual([]);
    });

    it('accepts Math.random() when spied or stubbed in test or enclosing suite', () => {
      expect(
        findings(
          `describe('with random spy', () => {
             beforeEach(() => {
               vi.spyOn(Math, 'random').mockReturnValue(0.25);
             });

             it('uses mocked random', () => {
               expect(Math.random()).toBe(0.25);
             });
           });

           it('uses jest.spyOn(Math, random) inline', () => {
             jest.spyOn(Math, 'random').mockReturnValue(0.5);
             expect(Math.random()).toBe(0.5);
           });

           it('uses sinon.stub(Math, random)', () => {
             sinon.stub(Math, 'random').returns(0.75);
             assert.equal(Math.random(), 0.75);
           });`,
          [nonDeterministicTestInput],
        ),
      ).toEqual([]);
    });

    it('ignores deterministic Date constructors, non-assertion calls, and custom helpers', () => {
      expect(
        findings(
          `it('uses deterministic inputs', () => {
             expect.assertions(3);
             const start = Date.now();
             const fixed = new Date('2026-05-01T00:00:00Z');
             expect(fixed.getUTCFullYear()).toBe(2026);
             expect(new Date(1700000000000).getTime()).toBe(1700000000000);
             expect(seededRng.random()).toBeLessThan(1);
             expect(clock.now()).toBeGreaterThan(0);
             expect(Math.random).toBeDefined();
             assert(start > 0);
           });`,
          [nonDeterministicTestInput],
        ),
      ).toEqual([]);
    });
  });
});

describe('sharedMutableTestState', () => {
  describe('positive cases', () => {
    it('flags module-scoped and describe-scoped let variables mutated across multiple tests without hooks', () => {
      const result = findings(
        `let globalCounter = 0;

         it('increments global once', () => {
           globalCounter += 1;
           expect(globalCounter).toBe(1);
         });

         it('increments global twice', () => {
           globalCounter++;
           expect(globalCounter).toBe(2);
         });

         describe('suite counter', () => {
           let localCounter = 0;

           test('sets value', () => {
             localCounter = 10;
             expect(localCounter).toBe(10);
           });

           test('mutates via destructuring', () => {
             [localCounter] = [20];
             expect(localCounter).toBe(20);
           });
         });`,
        [sharedMutableTestState],
      );

      expect(result).toHaveLength(2);
      expect(result[0]?.rule).toBe('shared-mutable-test-state');
      expect(result[0]?.severity).toBe('P2');
      expect(result[0]?.message).toContain('let globalCounter');
      expect(result[0]?.hint).toContain('beforeEach()/afterEach()');
      expect(result[1]?.message).toContain('let localCounter');
    });

    it('flags collection and object mutations across tests when only beforeAll or unrelated beforeEach is present', () => {
      const result = findings(
        `describe('shared collections and objects', () => {
           let items: string[] = [];
           let state = { count: 0 };

           beforeAll(() => {
             items = [];
           });

           beforeEach(() => {
             unrelatedSetup();
           });

           it('pushes first item', () => {
             items.push('a');
             state.count += 1;
             expect(items).toHaveLength(1);
           });

           it('mutates second time', () => {
             items.splice(0, 0, 'b');
             delete (state as Record<string, unknown>).count;
             expect(items).toContain('b');
           });
         });`,
        [sharedMutableTestState],
      );

      expect(result).toHaveLength(2);
      expect(result[0]?.message).toContain('let items');
      expect(result[1]?.message).toContain('let state');
    });

    it('flags shared let across sibling suites when reset hooks do not cover all mutating tests', () => {
      const result = findings(
        `let sharedState: { count: number } | null = { count: 0 };
         let partiallyReset = 0;

         describe('first suite', () => {
           beforeEach(() => {
             if (sharedState) sharedState.count = 0;
             partiallyReset = 0;
           });

           it('reassigns sharedState and updates partiallyReset', () => {
             sharedState = null;
             partiallyReset += 1;
             expect(partiallyReset).toBe(1);
           });
         });

         describe('second suite', () => {
           it('reassigns without hook protection', () => {
             sharedState = { count: 2 };
             partiallyReset += 2;
             expect(partiallyReset).toBe(2);
           });
         });`,
        [sharedMutableTestState],
      );

      expect(result).toHaveLength(2);
      expect(result[0]?.message).toContain('let sharedState');
      expect(result[1]?.message).toContain('let partiallyReset');
    });
  });

  describe('safe patterns (no false positives)', () => {
    it('accepts shared let reset in beforeEach, afterEach, Playwright hooks, or helper functions', () => {
      expect(
        findings(
          `let moduleCount = 0;
           function resetModuleCount() {
             moduleCount = 0;
           }

           beforeEach(resetModuleCount);

           it('first', () => {
             moduleCount++;
             expect(moduleCount).toBe(1);
           });

           it('second', () => {
             moduleCount += 2;
             expect(moduleCount).toBe(2);
           });

           describe('afterEach and collection resets', () => {
             let items: string[] = [];
             let cache = new Map<string, number>();
             let state = { active: false };

             afterEach(() => {
               items.length = 0;
               cache.clear();
               state.active = false;
             });

             test.beforeEach(() => {
               // Playwright hook style alongside afterEach
             });

             it('mutates all three', () => {
               items.push('x');
               cache.set('x', 1);
               state.active = true;
               expect(state.active).toBe(true);
             });

             it('mutates all three again', () => {
               items.push('y');
               cache.set('y', 2);
               Object.assign(state, { active: true });
               expect(items).toContain('y');
             });
           });`,
          [sharedMutableTestState],
        ),
      ).toEqual([]);
    });

    it('accepts module let mutated only inside one guarded describe, single-test mutation, or read-only usage', () => {
      expect(
        findings(
          `let client: ApiClient;
           let singleWrite = 0;
           let scopedToOneSuite = 0;

           beforeAll(() => {
             client = createClient();
           });

           it('reads client and writes singleWrite once', async () => {
             singleWrite += 1;
             await client.delete('/users/1');
             expect(singleWrite).toBe(1);
           });

           it('reads client and deletes second user via API', async () => {
             await client.delete('/users/2');
             expect(singleWrite).toBe(1);
           });

           describe('guarded child suite', () => {
             beforeEach(() => {
               scopedToOneSuite = 0;
             });

             it('a', () => {
               scopedToOneSuite++;
               expect(scopedToOneSuite).toBe(1);
             });

             it('b', () => {
               scopedToOneSuite++;
               expect(scopedToOneSuite).toBe(1);
             });
           });`,
          [sharedMutableTestState],
        ),
      ).toEqual([]);
    });

    it('ignores test-local let, const, for-loop indices, and shadowed identifiers', () => {
      expect(
        findings(
          `let counter = 0;
           const constantItems = [1, 2];

           describe('shadowed scope', () => {
             let counter = 0;
             afterEach(() => {
               counter = 0;
             });

             it('mutates shadowed describe counter', () => {
               counter++;
               expect(counter).toBe(1);
             });

             it('mutates shadowed describe counter again', () => {
               counter += 2;
               expect(counter).toBe(2);
             });
           });

           it('shadows with local let and parameter', () => {
             let counter = 0;
             counter++;
             const helper = (counter: number) => {
               return counter + 1;
             };
             for (let i = 0; i < constantItems.length; i++) {
               expect(helper(i)).toBeGreaterThan(0);
             }
             expect(counter).toBe(1);
           });

           it('shadows with catch binding', () => {
             try {
               throw new Error('boom');
             } catch (counter) {
               expect(counter).toBeInstanceOf(Error);
             }
           });`,
          [sharedMutableTestState],
        ),
      ).toEqual([]);
    });
  });
});

describe('asyncTestWithDoneCallback', () => {
  describe('positive cases', () => {
    it('flags async it/test arrow and function callbacks declaring done, cb, or callback parameters', () => {
      const result = findings(
        `it('resolves order', async (done) => {
           const order = await createOrder();
           expect(order.id).toBeDefined();
           done();
         });

         test('saves profile', async (cb) => {
           await saveProfile();
           expect(saved).toBe(true);
           cb();
         });

         it('classic function test', async function (callback) {
           await runJob();
           expect(true).toBe(true);
           callback();
         });`,
        [asyncTestWithDoneCallback],
      );

      expect(result).toHaveLength(3);
      expect(result[0]?.rule).toBe('async-test-with-done-callback');
      expect(result[0]?.severity).toBe('P1');
      expect(result[0]?.message).toContain('"done"');
      expect(result[0]?.hint).toContain('"done"');
      expect(result[1]?.message).toContain('"cb"');
      expect(result[2]?.message).toContain('"callback"');
    });

    it('flags chained test modifiers and parameterized it.each when explicit done/cb is declared', () => {
      const result = findings(
        `test.concurrent('concurrent race', async (done) => {
           await work();
           done();
         });

         it.each([1, 2])('item %i', async (item, done) => {
           await processItem(item);
           expect(item).toBeGreaterThan(0);
           done();
         });`,
        [asyncTestWithDoneCallback],
      );

      expect(result).toHaveLength(2);
      expect(result[0]?.rule).toBe('async-test-with-done-callback');
      expect(result[1]?.message).toContain('"done"');
    });
  });

  describe('safe patterns (no false positives)', () => {
    it('accepts synchronous done callbacks and parameterless async tests', () => {
      expect(
        findings(
          `it('sync callback test', (done) => {
             onComplete(() => {
               expect(true).toBe(true);
               done();
             });
           });

           test('pure async test', async () => {
             await expect(fetchData()).resolves.toBe('ok');
           });`,
          [asyncTestWithDoneCallback],
        ),
      ).toEqual([]);
    });

    it('accepts Playwright destructured fixtures, parameterized each/for data args, this types, rest params, and node:test context', () => {
      expect(
        findings(
          `import test from 'node:test';

           test('playwright page fixture', async ({ page }) => {
             await expect(page.locator('#app')).toBeVisible();
           });

           it.each([
             [1, 2],
             [3, 4],
           ])('adds %i + %i', async (a, b) => {
             expect(await addAsync(a, b)).toBe(a + b);
           });

           test.for([10, 20])('processes %i', async (value) => {
             expect(await checkAsync(value)).toBe(true);
           });

           it.each\`
             a    | b
             \${1} | \${2}
           \`('table add $a + $b', async ({ a, b }) => {
             expect(await addAsync(a, b)).toBe(a + b);
           });

           test('node test context', async (t) => {
             await expect(runCheck()).resolves.toBe(true);
           });

           it('mocha this context and rest args', async function (this: unknown, ...args: unknown[]) {
             expect(args).toBeDefined();
           });`,
          [asyncTestWithDoneCallback],
        ),
      ).toEqual([]);
    });
  });
});

describe('weakMockCallAssertion', () => {
  describe('positive cases', () => {
    it('flags .toHaveBeenCalled() and .toBeCalled() when no argument or count assertion exists for that spy', () => {
      const result = findings(
        `it('sends notification', () => {
           const sendSpy = jest.fn();
           notifyUser(sendSpy);
           expect(sendSpy).toHaveBeenCalled();
         });

         test('writes audit log with alias and member spy', () => {
           const auditMock = vi.fn();
           runTask();
           expect(auditMock).toBeCalled();
           expect(mailer.send).toHaveBeenCalled();
           expect.soft(metrics.track).toHaveBeenCalled();
         });`,
        [weakMockCallAssertion],
      );

      expect(result).toHaveLength(4);
      expect(result[0]?.rule).toBe('weak-mock-call-assertion');
      expect(result[0]?.severity).toBe('P2');
      expect(result[0]?.message).toContain('expect(sendSpy).toHaveBeenCalled()');
      expect(result[0]?.hint).toContain('.toHaveBeenCalledWith(...)');
      expect(result[1]?.message).toContain('expect(auditMock).toBeCalled()');
      expect(result[2]?.message).toContain('expect(mailer.send).toHaveBeenCalled()');
      expect(result[3]?.message).toContain('expect(metrics.track).toHaveBeenCalled()');
    });

    it('flags a weak spy assertion even when another spy or sibling test uses stronger assertions', () => {
      const result = findings(
        `describe('mixed spies', () => {
           it('strong test does not mask sibling', () => {
             expect(primarySpy).toHaveBeenCalledWith('ok');
           });

           it('only checks primarySpy weakly while checking secondarySpy strongly', () => {
             expect(primarySpy).toHaveBeenCalled();
             expect(secondarySpy).toHaveBeenCalledWith(42);
           });
         });`,
        [weakMockCallAssertion],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.message).toContain('expect(primarySpy).toHaveBeenCalled()');
    });
  });

  describe('safe patterns (no false positives)', () => {
    it('accepts .toHaveBeenCalled() / .toBeCalled() when paired with arg or call-count assertions in the same test', () => {
      expect(
        findings(
          `it('verifies call arguments and counts', () => {
             expect(spyA).toHaveBeenCalled();
             expect(spyA).toHaveBeenCalledWith('user-1', { admin: true });

             expect(spyB).toBeCalled();
             expect(spyB).toHaveBeenCalledTimes(2);

             expect(spyC).toHaveBeenCalled();
             expect(spyC).toBeCalledTimes(1);

             expect(spyD).toHaveBeenCalled();
             expect(spyD).toHaveBeenLastCalledWith('final');

             expect(spyE).toHaveBeenCalled();
             expect(spyE).toHaveBeenNthCalledWith(1, 'first');

             expect(spyF).toHaveBeenCalled();
             expect(spyF).toHaveBeenCalledOnce();

             expect(spyG).toHaveBeenCalled();
             expect(spyG).toHaveBeenCalledExactlyOnceWith('exact');
           });`,
          [weakMockCallAssertion],
        ),
      ).toEqual([]);
    });

    it('accepts negated call assertions, direct mock.calls inspection, and standalone strong assertions', () => {
      expect(
        findings(
          `it('checks non-invocation and direct mock.calls', () => {
             expect(unusedSpy).not.toHaveBeenCalled();
             expect(disabledMock).not.toBeCalled();

             expect(batchSpy).toHaveBeenCalled();
             expect(batchSpy.mock.calls).toHaveLength(2);

             expect(lastSpy).toHaveBeenCalled();
             expect(lastSpy.mock.lastCall).toEqual(['done']);

             expect(directSpy).toHaveBeenCalledWith('payload');
             expect(countedSpy).toHaveBeenCalledTimes(3);
           });`,
          [weakMockCallAssertion],
        ),
      ).toEqual([]);
    });
  });

  describe('earlyReturnBeforeAssertion', () => {
    it('flags conditional early return before any assertion executes', () => {
      const result = findings(
        `it('validates active user', async () => {
           const user = await fetchUser();
           if (!user) return;
           expect(user.isActive).toBe(true);
         });`,
        [earlyReturnBeforeAssertion],
      );

      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        rule: 'early-return-before-assertion',
        severity: 'P1',
        line: 3,
      });
      expect(result[0]?.message).toContain('validates active user');
    });

    it('flags unconditional early return, switch-case return, and loop return before assertion', () => {
      const result = findings(
        `it('top level return', () => {
           return;
           expect(1).toBe(2);
         });

         it('switch and loop returns', () => {
           switch (mode) {
             case 'skip':
               return;
             default:
               break;
           }
           for (const item of items) {
             if (!item.ready) return;
           }
           expect(items.length).toBeGreaterThan(0);
         });`,
        [earlyReturnBeforeAssertion],
      );

      expect(result).toHaveLength(3);
      expect(result.map((f) => f.rule)).toEqual([
        'early-return-before-assertion',
        'early-return-before-assertion',
        'early-return-before-assertion',
      ]);
    });

    it('accepts return statements that return an assertion or promise chain with assertions', () => {
      expect(
        findings(
          `it('returns expect promise', () => {
             return expect(fetchOrder()).resolves.toEqual({ ok: true });
           });

           it('returns promise chain asserting result', () => {
             return fetchOrder().then((order) => {
               expect(order.id).toBe(1);
             });
           });`,
          [earlyReturnBeforeAssertion],
        ),
      ).toEqual([]);
    });

    it('accepts early return after a guaranteed assertion or branch-local assertion', () => {
      expect(
        findings(
          `it('early returns after prior assertion', () => {
             const res = runCheck();
             expect(res).toBeDefined();
             if (!res.hasDetails) return;
             expect(res.details).toHaveLength(2);
           });

           it('asserts inside branch before returning', () => {
             if (fastPath) {
               expect(fastPath.ok).toBe(true);
               return;
             }
             expect(slowPath()).toBe(true);
           });`,
          [earlyReturnBeforeAssertion],
        ),
      ).toEqual([]);
    });

    it('accepts assertion plan guards and ignores returns inside nested callbacks', () => {
      expect(
        findings(
          `it('guarded with hasAssertions', () => {
             expect.hasAssertions();
             if (skipBranch) return;
             expect(compute()).toBe(42);
           });

           it('guarded with assertions(n)', () => {
             expect.assertions(1);
             if (skipBranch) return;
             expect(compute()).toBe(42);
           });

           it('ignores return inside nested map callback', () => {
             const values = items.map((item) => {
               if (!item) return 0;
               return item.score;
             });
             expect(values).toEqual([10, 20]);
           });`,
          [earlyReturnBeforeAssertion],
        ),
      ).toEqual([]);
    });

    it('does not duplicate no-assertion when a test contains zero assertions', () => {
      expect(
        findings(
          `it('empty test with return', () => {
             if (flag) return;
           });`,
          [earlyReturnBeforeAssertion],
        ),
      ).toEqual([]);
    });
  });

  describe('custom assertionHelpers support', () => {
    it('recognizes bare and dotted custom assertion helpers across AST rules', () => {
      const code = `
        it('uses bare helper', () => {
          const order = buildOrder();
          assertValidOrder(order);
        });

        it('uses dotted helper', () => {
          const spy = jest.fn();
          trigger(spy);
          testUtils.verifyPayload(spy, { ok: true });
        });

        it('respects helper in conditional and early-return rules', () => {
          const result = buildOrder();
          assertValidOrder(result);
          if (!result.extra) return;
          testUtils.verifyPayload(result.extra);
        });
      `;

      expect(
        analyzeSource('helpers.test.ts', code, undefined, {
          assertionHelpers: ['assertValidOrder', 'testUtils.verifyPayload'],
        }),
      ).toEqual([]);

      const withoutHelpers = analyzeSource('helpers.test.ts', code);
      expect(withoutHelpers.some((f) => f.rule === 'no-assertion')).toBe(true);
      expect(withoutHelpers.some((f) => f.rule === 'mock-without-assertion')).toBe(true);
    });

    it('integrates custom helpers with conditionalAssertion, assertionInCatch, and swallowedAssertionError', () => {
      const conditionalCode = `
        it('conditional custom helper', () => {
          if (ready) {
            assertValidOrder(order);
          }
        });
      `;
      const condFindings = analyzeSource('cond.test.ts', conditionalCode, [conditionalAssertion], {
        assertionHelpers: ['assertValidOrder'],
      });
      expect(condFindings).toHaveLength(1);
      expect(condFindings[0]?.rule).toBe('conditional-assertion');

      const catchCode = `
        it('helper in catch', async () => {
          try {
            await risky();
          } catch (err) {
            assertDomainError(err);
          }
        });
      `;
      const catchFindings = analyzeSource('catch.test.ts', catchCode, [assertionInCatch], {
        assertionHelpers: ['assertDomainError'],
      });
      expect(catchFindings).toHaveLength(1);
      expect(catchFindings[0]?.rule).toBe('assertion-in-catch');

      const swallowedCode = `
        it('swallowed helper error', () => {
          try {
            assertValidOrder(order);
          } catch (err) {
            console.log(err);
          }
        });
      `;
      const swallowedFindings = analyzeSource(
        'swallowed.test.ts',
        swallowedCode,
        [swallowedAssertionError],
        { assertionHelpers: ['assertValidOrder'] },
      );
      expect(swallowedFindings).toHaveLength(1);
      expect(swallowedFindings[0]?.rule).toBe('swallowed-assertion-error');
    });
  });
});

describe('mutableClockWithoutFakeTimers', () => {
  describe('positive cases', () => {
    it('flags unmocked Date.now(), new Date(), and performance.now() inside assertions and custom helpers', () => {
      const result = findings(
        `it('asserts against wall-clock APIs', async () => {
           expect(Date.now()).toBeGreaterThan(0);
           expect(item.updatedAt).toEqual(new Date());
           expect(performance.now() - startedAt).toBeLessThan(100);
           expect.soft(globalThis.performance.now()).toBeGreaterThanOrEqual(0);
           await expect.poll(() => new window.Date().getTime()).toBeGreaterThan(0);
           await expect(saveEntry({ at: global.Date.now() })).resolves.toBeDefined();
           assert.isAbove(performance.now(), 0);
           assert(Date.now() > 0);
           cy.wrap(Date.now()).should('be.gt', 0);
           cy.get('.ts').should('eq', new Date().getUTCFullYear());
         });`,
        [mutableClockWithoutFakeTimers],
      );

      expect(result).toHaveLength(10);
      expect(result[0]?.rule).toBe('mutable-clock-without-fake-timers');
      expect(result[0]?.severity).toBe('P2');
      expect(result[0]?.message).toContain('Assertion in "asserts against wall-clock APIs"');
      expect(result[0]?.message).toContain('Date.now()');
      expect(result[1]?.message).toContain('new Date()');
      expect(result[2]?.message).toContain('performance.now()');
      expect(result[2]?.hint).toContain('stub performance.now()');
      expect(result[3]?.message).toContain('performance.now()');
      expect(result[4]?.message).toContain('new Date()');
      expect(result[5]?.message).toContain('Date.now()');
      expect(result[6]?.message).toContain('performance.now()');
      expect(result[7]?.message).toContain('Date.now()');
      expect(result[8]?.message).toContain('Date.now()');
      expect(result[9]?.message).toContain('new Date()');

      const helperFindings = analyzeSource(
        'custom-clock.test.ts',
        `it('passes wall clock into custom assertion helper', () => {
           assertValidTimestamp(new Date());
         });`,
        [mutableClockWithoutFakeTimers],
        { assertionHelpers: ['assertValidTimestamp'] },
      );
      expect(helperFindings).toHaveLength(1);
      expect(helperFindings[0]?.message).toContain('new Date()');
    });

    it('flags unmocked wall-clock calls inside comparisons without double-reporting assertions', () => {
      const result = findings(
        `test('compares wall clock directly in test body', () => {
           if (Date.now() > deadline) {
             throw new Error('expired');
           }
           const fastEnough = performance.now() - startedAt < 50;
           const matchesYear = new Date().getUTCFullYear() === 2026;
           const notMidnight = new self.Date().getUTCHours() !== 0;
           while (Date.now() <= waitUntil) {
             step();
           }
           const label = performance.now() >= 10 ? 'slow' : 'fast';
           expect(Date.now() > startedAt).toBe(true);
           expect(fastEnough && matchesYear && notMidnight && label.length > 0).toBe(true);
         });`,
        [mutableClockWithoutFakeTimers],
      );

      expect(result).toHaveLength(7);
      expect(result[0]?.message).toContain('Comparison in "compares wall clock directly in test body"');
      expect(result[0]?.message).toContain('Date.now()');
      expect(result[1]?.message).toContain('performance.now()');
      expect(result[2]?.message).toContain('new Date()');
      expect(result[3]?.message).toContain('new Date()');
      expect(result[4]?.message).toContain('Date.now()');
      expect(result[5]?.message).toContain('performance.now()');
      expect(result[6]?.message).toContain('Assertion in "compares wall clock directly in test body"');
      expect(result[6]?.message).toContain('Date.now()');
      // Line 12 expect(Date.now() > startedAt).toBe(true) is reported once as Assertion, not Comparison
      expect(
        findings(
          `it('single report on comparison inside expect', () => {
             expect(Date.now() > startedAt).toBe(true);
           });`,
          [mutableClockWithoutFakeTimers],
        ),
      ).toHaveLength(1);
    });

    it('isolates fake-timer setups across sibling tests, suites, spy targets, and restoration order', () => {
      const result = findings(
        `describe('isolated clock scopes', () => {
           it('uses fake timers locally', () => {
             jest.useFakeTimers();
             expect(Date.now()).toBe(0);
           });

           it('does not inherit fake timers from sibling test', () => {
             expect(Date.now()).toBeGreaterThan(0);
           });

           it('spies only on Date.now so new Date and performance.now remain mutable', () => {
             jest.spyOn(Date, 'now').mockReturnValue(100);
             expect(Date.now()).toBe(100);
             expect(new Date().getTime()).toBe(100);
             expect(performance.now()).toBeGreaterThan(0);
           });

           it('checks wall clock before enabling fake timers and after restoring real timers', () => {
             expect(Date.now()).toBeGreaterThan(0);
             jest.useFakeTimers();
             expect(Date.now()).toBe(0);
             jest.useRealTimers();
             expect(Date.now()).toBeGreaterThan(0);
           });

           it('restores sinon clock, playwright clock, node mock timers, and stubs mid-test', () => {
             const clock = sinon.useFakeTimers();
             expect(Date.now()).toBe(0);
             clock.restore();
             expect(Date.now()).toBeGreaterThan(0);

             sinon.useFakeTimers();
             sinon.restore();
             expect(new Date().getFullYear()).toBe(2026);

             page.clock.install();
             page.clock.uninstall();
             expect(Date.now()).toBeGreaterThan(0);

             t.mock.timers.enable();
             t.mock.timers.reset();
             expect(Date.now()).toBeGreaterThan(0);

             vi.stubGlobal('performance', { now: () => 5 });
             expect(performance.now()).toBe(5);
             vi.unstubAllGlobals();
             expect(performance.now()).toBeGreaterThan(0);

             jest.spyOn(performance, 'now').mockReturnValue(1);
             jest.restoreAllMocks();
             expect(performance.now()).toBeGreaterThan(0);
           });
         });

         describe('parent with beforeEach fake timers', () => {
           beforeEach(() => {
             vi.useFakeTimers();
           });

           describe('child opting out to real timers', () => {
             beforeEach(() => {
               vi.useRealTimers();
             });

             it('flags real clock after opt-out', () => {
               expect(Date.now()).toBeGreaterThan(0);
             });
           });
         });`,
        [mutableClockWithoutFakeTimers],
      );

      expect(result).toHaveLength(12);
      expect(result[0]?.message).toContain('does not inherit fake timers from sibling test');
      expect(result[1]?.message).toContain('new Date()');
      expect(result[2]?.message).toContain('performance.now()');
      expect(result[3]?.message).toContain('checks wall clock before enabling');
      expect(result[4]?.message).toContain('checks wall clock before enabling');
      expect(result[11]?.message).toContain('flags real clock after opt-out');
    });
  });

  describe('safe patterns (no false positives)', () => {
    it('accepts assertions and comparisons when fake timers or setSystemTime are active in test, suite, or hooks', () => {
      expect(
        findings(
          `function enableSuiteClock() {
             vi.useFakeTimers();
             vi.setSystemTime(new Date('2026-12-13T12:00:00Z'));
           }

           describe('jest beforeEach and afterEach cleanup', () => {
             let clock;
             beforeEach(() => {
               jest.useFakeTimers();
               jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
             });
             afterEach(() => {
               jest.useRealTimers();
             });

             it('checks Date.now, new Date, and performance.now safely', () => {
               expect(Date.now()).toBe(1767225600000);
               expect(new Date().getUTCFullYear()).toBe(2026);
               expect(performance.now()).toBeGreaterThanOrEqual(0);
               if (Date.now() < 0) throw new Error('impossible');
             });
           });

           describe('helper hook and mocha before/after', () => {
             beforeEach(enableSuiteClock);

             it('inherits fake timers from helper hook', () => {
               expect(Date.now()).toBe(1797163200000);
             });
           });

           describe('mocha hooks and sinon clock variable', () => {
             let sinonClock;
             before(() => {
               sinonClock = sinon.useFakeTimers();
             });
             after(() => {
               sinonClock.restore();
             });

             it('accepts assertions protected by sinon before hook', () => {
               expect(Date.now()).toBe(0);
             });
           });

           it('supports standalone setSystemTime, useFakeTimers, FakeTimers, cy.clock, playwright, node:test, and finally cleanup', () => {
             setSystemTime(1700000000000);
             expect(new Date().getTime()).toBe(1700000000000);

             useFakeTimers();
             try {
               expect(Date.now()).toBe(0);
             } finally {
               useRealTimers();
             }

             FakeTimers.install();
             expect(Date.now()).toBe(0);

             cy.clock();
             cy.wrap(Date.now()).should('eq', 0);

             page.clock.install();
             page.clock.setFixedTime(new Date('2026-12-13T00:00:00Z'));
             expect(Date.now()).toBeGreaterThan(0);

             t.mock.timers.enable();
             t.mock.timers.setTime(1000);
             expect(Date.now()).toBe(1000);
           });`,
          [mutableClockWithoutFakeTimers],
        ),
      ).toEqual([]);
    });

    it('accepts targeted spies/stubs, setup fixtures, timestamps outside expectations, deterministic Dates, and shadowed bindings', () => {
      expect(
        findings(
          `import { performance } from 'node:perf_hooks';

           const MODULE_FIXTURE = { createdAt: new Date(), ts: Date.now() };

           beforeEach(() => {
             const bootTime = Date.now();
             if (bootTime < 0) throw new Error('invalid');
           });

           it('uses targeted spies and stubGlobal', () => {
             jest.spyOn(Date, 'now').mockReturnValue(42);
             expect(Date.now()).toBe(42);

             vi.spyOn(performance, 'now').mockReturnValue(15);
             expect(performance.now()).toBe(15);

             jest.spyOn(globalThis, 'Date');
             expect(new Date().getTime()).toBeGreaterThan(0);

             jest.spyOn(globalThis, 'performance');
             expect(performance.now()).toBeGreaterThanOrEqual(0);

             vi.stubGlobal('Date', MockDate);
             expect(new Date().getUTCFullYear()).toBe(2026);

             vi.stubGlobal('performance', { now: () => 99 });
             expect(globalThis.performance.now()).toBe(99);
           });

           it('ignores setup fixtures, timestamps outside assertions/comparisons, and fixed Date constructors', () => {
             const startedAt = Date.now();
             const perfStart = performance.now();
             const payload = { id: 'ord-1', createdAt: new Date(), startedAt };
             const elapsed = performance.now() - perfStart;
             const fixedIso = new Date('2026-12-13T00:00:00Z');
             const fixedEpoch = new Date(1700000000000);

             expect(payload.id).toBe('ord-1');
             expect(elapsed).toBeGreaterThanOrEqual(0);
             expect(fixedIso.getUTCFullYear()).toBe(2026);
             expect(fixedEpoch.getTime()).toBe(1700000000000);
             expect(new Date('2026-01-01') < new Date('2026-12-31')).toBe(true);
             expect(clock.now()).toBeGreaterThan(0);
             expect(Date.now).toBeDefined();
             expect(typeof performance.now).toBe('function');
             cy.visit('/orders?ts=' + Date.now()).should('exist');
             assert(startedAt > 0);
             expect(MODULE_FIXTURE.ts).toBeGreaterThan(0);
           });

           it('ignores locally shadowed performance or Date identifiers', () => {
             const performance = { now: () => 123 };
             expect(performance.now()).toBe(123);

             const checkDate = (Date: { now: () => number }) => {
               expect(Date.now()).toBe(7);
             };
             checkDate({ now: () => 7 });
           });`,
          [mutableClockWithoutFakeTimers],
        ),
      ).toEqual([]);
    });
  });

  describe('unawaitedTestingLibraryAsync', () => {
    it('flags unawaited waitFor, waitForElementToBeRemoved, and unawaited findBy* queries in expect()', () => {
      const result = findings(
        `it('forgets await on Testing Library async utilities', async () => {
           waitFor(() => expect(saveSpy).toHaveBeenCalled());
           waitForElementToBeRemoved(() => screen.queryByText('Loading'));
           expect(screen.findByText('Saved')).toBeTruthy();
           expect(findAllByRole('row')).toHaveLength(2);
         });`,
        [unawaitedTestingLibraryAsync],
      );

      expect(result).toHaveLength(4);
      expect(result.every((f) => f.rule === 'unawaited-testing-library-async')).toBe(true);
      expect(result.every((f) => f.severity === 'P1')).toBe(true);
    });

    it('accepts awaited waitFor, returned waitFor, awaited findBy*, and .resolves/.rejects chains', () => {
      expect(
        findings(
          `it('properly awaits Testing Library async calls', async () => {
             await waitFor(() => expect(saveSpy).toHaveBeenCalled());
             await waitForElementToBeRemoved(() => screen.queryByText('Loading'));
             expect(await screen.findByText('Saved')).toBeInTheDocument();
             await expect(screen.findByRole('alert')).resolves.toBeVisible();
           });

           it('returns waitFor promise in synchronous test', () => {
             return waitFor(() => expect(doneSpy).toHaveBeenCalled());
           });`,
          [unawaitedTestingLibraryAsync],
        ),
      ).toEqual([]);
    });
  });
});

describe('broadErrorAssertion', () => {
  describe('positive cases', () => {
    it('flags zero-argument toThrow, toThrowError, and rejects variants', () => {
      const result = findings(
        `it('checks broad throw matchers', async () => {
           expect(() => parsePayload('')).toThrow();
           expect(() => parsePayload('')).toThrowError();
           await expect(fetchOrder()).rejects.toThrow();
           await expect(fetchOrder()).rejects.toThrowError();
           expect.soft(() => validate()).toThrow();
         });`,
        [broadErrorAssertion],
      );

      expect(result).toHaveLength(5);
      expect(result.every((f) => f.rule === 'broad-error-assertion')).toBe(true);
      expect(result.every((f) => f.severity === 'P2')).toBe(true);
      expect(result[0]?.message).toContain('expect(...).toThrow()');
      expect(result[1]?.message).toContain('expect(...).toThrowError()');
      expect(result[2]?.message).toContain('expect(...).rejects.toThrow()');
      expect(result[3]?.message).toContain('expect(...).rejects.toThrowError()');
      expect(result[0]?.hint).toContain('.toThrow(MyError)');
    });

    it('flags single-argument assert.throws, assert.rejects, and assert.strict variants', () => {
      const result = findings(
        `it('checks broad node/chai assert calls', async () => {
           assert.throws(() => parseConfig('{'));
           await assert.rejects(loadRemote());
           assert.strict.throws(() => decodeToken('bad'));
           await assert.strict.rejects(connectDb());
         });`,
        [broadErrorAssertion],
      );

      expect(result).toHaveLength(4);
      expect(result.every((f) => f.rule === 'broad-error-assertion')).toBe(true);
      expect(result.every((f) => f.severity === 'P2')).toBe(true);
      expect(result[0]?.message).toContain('assert.throws(...)');
      expect(result[1]?.message).toContain('assert.rejects(...)');
      expect(result[2]?.message).toContain('assert.strict.throws(...)');
      expect(result[3]?.message).toContain('assert.strict.rejects(...)');
    });
  });

  describe('safe patterns (no false positives)', () => {
    it('accepts constrained error matchers and negated .not.toThrow() / .not.toThrowError()', () => {
      expect(
        findings(
          `it('verifies specific errors and non-throwing behavior', async () => {
             expect(() => parsePayload('')).toThrow(SyntaxError);
             expect(() => parsePayload('')).toThrow('empty payload');
             expect(() => parsePayload('')).toThrow(/empty/i);
             expect(() => parsePayload('')).toThrowError(new Error('empty'));
             await expect(fetchOrder()).rejects.toThrow(/timeout/);
             await expect(fetchOrder()).rejects.toThrowError(NetworkError);

             expect(() => safeFn()).not.toThrow();
             expect(() => safeFn()).not.toThrowError();
             await expect(safeAsync()).rejects.not.toThrow();
             await expect(safeAsync()).rejects.not.toThrowError();

             assert.throws(() => parseConfig('{'), SyntaxError);
             assert.throws(() => parseConfig('{'), /unexpected/i);
             await assert.rejects(loadRemote(), { code: 'ECONNREFUSED' });
             assert.doesNotThrow(() => safeFn());
             await assert.doesNotReject(safeAsync());
             customObj.throws(() => safeFn());
           });`,
          [broadErrorAssertion],
        ),
      ).toEqual([]);
    });
  });
});

describe('unverifiedLoopAssertion', () => {
  describe('positive cases', () => {
    it('flags tests where all assertions live inside for, for..of, for..in, while, .forEach(), or .map()', () => {
      const result = findings(
        `it('checks via classic for loop', () => {
           for (let i = 0; i < items.length; i += 1) {
             expect(items[i]).toBeDefined();
           }
         });

         it('checks via for..of loop', () => {
           for (const item of fetchItems()) {
             expect(item.valid).toBe(true);
           }
         });

         it('checks via for..in loop', () => {
           for (const key in responseMap) {
             expect(responseMap[key]).toBeTruthy();
           }
         });

         it('checks via while loop', () => {
           while (cursor.hasNext()) {
             expect(cursor.next()).toBeDefined();
           }
         });

         it('checks via forEach', () => {
           items.forEach((item) => {
             expect(item.active).toBe(true);
           });
         });

         it('checks via map', async () => {
           await Promise.all(
             items.map(async (item) => {
               expect(await validate(item)).toBe(true);
             }),
           );
         });`,
        [unverifiedLoopAssertion],
      );

      expect(result).toHaveLength(6);
      expect(result.every((f) => f.rule === 'unverified-loop-assertion')).toBe(true);
      expect(result.every((f) => f.severity === 'P2')).toBe(true);
      expect(result[0]?.message).toContain('for loop');
      expect(result[1]?.message).toContain('for...of loop');
      expect(result[2]?.message).toContain('for...in loop');
      expect(result[3]?.message).toContain('while loop');
      expect(result[4]?.message).toContain('.forEach()');
      expect(result[5]?.message).toContain('.map()');
    });

    it('flags empty inline literals, spread-only arrays, non-throwing length return guards, and expect.any() outside loops', () => {
      const result = findings(
        `it('iterates empty array literal', () => {
           [].forEach((x) => {
             expect(x).toBeDefined();
           });
         });

         it('iterates spread-only array', () => {
           for (const x of [...dynamicItems]) {
             expect(x).toBeDefined();
           }
         });

         it('returns instead of throwing when empty', () => {
           if (items.length === 0) return;
           for (const item of items) {
             expect(item).toBeDefined();
           }
         });

         it('only defines asymmetric matcher outside loop', () => {
           const shape = { id: expect.any(Number) };
           items.forEach((item) => {
             expect(item).toEqual(shape);
           });
         });`,
        [unverifiedLoopAssertion],
      );

      expect(result).toHaveLength(4);
      expect(result.every((f) => f.rule === 'unverified-loop-assertion')).toBe(true);
    });
  });

  describe('safe patterns (no false positives)', () => {
    it('accepts expect.assertions, expect.hasAssertions, outside assertions, and throw-on-empty guards', () => {
      expect(
        findings(
          `it('guarded by expect.assertions', () => {
             expect.assertions(2);
             for (const item of items) {
               expect(item.valid).toBe(true);
             }
           });

           it('guarded by expect.hasAssertions', () => {
             expect.hasAssertions();
             items.forEach((item) => {
               expect(item.valid).toBe(true);
             });
           });

           it('guarded by a non-loop assertion', () => {
             expect(items.length).toBeGreaterThan(0);
             for (const item of items) {
               expect(item.valid).toBe(true);
             }
           });

           it('guarded by if (items.length === 0) throw', () => {
             if (items.length === 0) throw new Error('expected non-empty items');
             for (const item of items) {
               expect(item.valid).toBe(true);
             }
           });

           it('guarded by !items.size or reversed comparison with throw', () => {
             if (!resultSet.size) {
               throw new Error('empty set');
             }
             for (const entry of resultSet) {
               expect(entry).toBeDefined();
             }
           });

           it('guarded by positive length check with else throw', () => {
             if (items.length > 0) {
               items.forEach((item) => {
                 expect(item.ok).toBe(true);
               });
             } else {
               throw new Error('no items');
             }
           });`,
          [unverifiedLoopAssertion],
        ),
      ).toEqual([]);
    });

    it('accepts non-empty inline array/object literals, static bounded for loops, do..while, and tests with zero assertions', () => {
      expect(
        findings(
          `it('iterates non-empty inline array literal with forEach and map', () => {
             [1, 2, 3].forEach((n) => {
               expect(double(n)).toBe(n * 2);
             });
             (['a', 'b'] as const).map((s) => expect(s.length).toBe(1));
           });

           it('iterates non-empty inline array literal with for..of and object literal with for..in', () => {
             for (const label of ['alpha', 'beta']) {
               expect(format(label)).toContain(label);
             }
             for (const key in { first: 1, second: 2 }) {
               expect(key.length).toBeGreaterThan(0);
             }
           });

           it('uses static positive for-loop bounds and do..while', () => {
             for (let i = 0; i < 3; i += 1) {
               expect(compute(i)).toBeGreaterThanOrEqual(0);
             }
             do {
               expect(step()).toBe(true);
             } while (hasMore());
           });

           it('maps values inside an outer assertion', () => {
             expect(items.map((item) => item.id)).toEqual(['1', '2']);
           });

           it('does not duplicate no-assertion when there are zero assertions', () => {
             for (const item of items) {
               processItem(item);
             }
           });`,
          [unverifiedLoopAssertion],
        ),
      ).toEqual([]);
    });
  });
});

describe('spyNotRestored', () => {
  describe('positive cases', () => {
    it('flags jest.spyOn and vi.spyOn calls with accurate 1-based line and column when never restored', () => {
      const code = [
        "describe('spy leaks', () => {",
        "  it('spies with jest without restoring', () => {",
        "    const fetchSpy = jest.spyOn(api, 'fetch').mockResolvedValue({ ok: true });",
        '    api.fetch();',
        '    expect(fetchSpy).toHaveBeenCalledTimes(1);',
        '  });',
        '',
        "  it('spies with vi without assigning or restoring', () => {",
        "    vi.spyOn(console, 'error').mockImplementation(() => {});",
        '    runRisky();',
        '    expect(console.error).toHaveBeenCalledWith("boom");',
        '  });',
        '});',
      ].join('\n');

      const result = findings(code, [spyNotRestored]);

      expect(result).toHaveLength(2);
      expect(result.every((f) => f.rule === 'spy-not-restored')).toBe(true);
      expect(result.every((f) => f.severity === 'P2')).toBe(true);

      expect(result[0]?.line).toBe(3);
      expect(result[0]?.column).toBe(22);
      expect(result[0]?.message).toContain("jest.spyOn(api, 'fetch')");
      expect(result[0]?.hint).toContain('fetchSpy.mockRestore()');
      expect(result[0]?.hint).toContain('jest.restoreAllMocks()');

      expect(result[1]?.line).toBe(9);
      expect(result[1]?.column).toBe(5);
      expect(result[1]?.message).toContain("vi.spyOn(console, 'error')");
      expect(result[1]?.hint).toContain('.mockRestore()');
      expect(result[1]?.hint).toContain('vi.restoreAllMocks()');
    });

    it('still flags spies when only clearAllMocks or resetAllMocks are called', () => {
      const result = findings(
        `describe('insufficient cleanup', () => {
           afterEach(() => {
             jest.clearAllMocks();
             jest.resetAllMocks();
             vi.clearAllMocks();
             vi.resetAllMocks();
           });

           it('leaks spy implementation across tests', () => {
             const spy = jest.spyOn(service, 'compute').mockReturnValue(42);
             expect(service.compute()).toBe(42);
             expect(spy).toHaveBeenCalledTimes(1);
           });
         });`,
        [spyNotRestored],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('spy-not-restored');
      expect(result[0]?.message).toContain("jest.spyOn(service, 'compute')");
    });

    it('flags an unrestored spy even when another named spy in the same file calls .mockRestore()', () => {
      const result = findings(
        `describe('partial spy cleanup', () => {
           it('restores first spy', () => {
             const firstSpy = jest.spyOn(logger, 'info');
             logger.info('ok');
             expect(firstSpy).toHaveBeenCalledWith('ok');
             firstSpy.mockRestore();
           });

           it('forgets to restore second spy', () => {
             const secondSpy = vi.spyOn(logger, 'warn');
             logger.warn('careful');
             expect(secondSpy).toHaveBeenCalledWith('careful');
           });
         });`,
        [spyNotRestored],
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.rule).toBe('spy-not-restored');
      expect(result[0]?.message).toContain("vi.spyOn(logger, 'warn')");
      expect(result[0]?.hint).toContain('secondSpy.mockRestore()');
    });
  });

  describe('safe patterns (no false positives)', () => {
    it('accepts spies restored via .mockRestore() directly, in afterEach, via optional chaining, or via collection cleanup', () => {
      expect(
        findings(
          `describe('direct mockRestore', () => {
             let sharedSpy: jest.SpyInstance;

             beforeEach(() => {
               sharedSpy = jest.spyOn(clock, 'now').mockReturnValue(100);
             });

             afterEach(() => {
               sharedSpy?.mockRestore();
             });

             it('restores inline and shared spies', () => {
               const localSpy = vi.spyOn(api, 'get').mockResolvedValue('ok');
               expect(clock.now()).toBe(100);
               expect(localSpy).toBeDefined();
               localSpy.mockRestore();
             });
           });`,
          [spyNotRestored],
        ),
      ).toEqual([]);

      expect(
        findings(
          `describe('collection mockRestore', () => {
             const spies: Array<{ mockRestore(): void }> = [];

             afterEach(() => {
               spies.forEach((s) => s.mockRestore());
             });

             it('tracks spy in array for cleanup', () => {
               spies.push(jest.spyOn(api, 'post'));
               api.post('/items');
               expect(spies).toHaveLength(1);
             });
           });`,
          [spyNotRestored],
        ),
      ).toEqual([]);

      expect(
        findings(
          `describe('cast mockRestore', () => {
             afterEach(() => {
               (console.warn as jest.Mock).mockRestore();
             });

             it('spies on console.warn', () => {
               jest.spyOn(console, 'warn').mockImplementation(() => {});
               console.warn('test');
               expect(console.warn).toHaveBeenCalledWith('test');
             });
           });`,
          [spyNotRestored],
        ),
      ).toEqual([]);
    });

    it('accepts spies when jest.restoreAllMocks() or vi.restoreAllMocks() is called or passed to afterEach/afterAll', () => {
      expect(
        findings(
          `describe('jest restoreAllMocks', () => {
             afterEach(() => {
               jest.restoreAllMocks();
             });

             it('uses jest.spyOn safely', () => {
               const spy = jest.spyOn(api, 'fetch');
               api.fetch();
               expect(spy).toHaveBeenCalledTimes(1);
             });
           });`,
          [spyNotRestored],
        ),
      ).toEqual([]);

      expect(
        findings(
          `describe('vitest restoreAllMocks', () => {
             afterEach(() => vi.restoreAllMocks());

             it('uses vi.spyOn safely', () => {
               const spy = vi.spyOn(mailer, 'send');
               mailer.send('hi');
               expect(spy).toHaveBeenCalledWith('hi');
             });
           });`,
          [spyNotRestored],
        ),
      ).toEqual([]);

      expect(
        findings(
          `describe('callback reference restoreAllMocks', () => {
             afterEach(vi.restoreAllMocks);

             it('uses vi.spyOn safely with callback hook', () => {
               vi.spyOn(Date, 'now').mockReturnValue(123);
               expect(Date.now()).toBe(123);
             });
           });`,
          [spyNotRestored],
        ),
      ).toEqual([]);
    });

    it('accepts auto-disposed using spies and files using jest.fn() / vi.fn() without spyOn', () => {
      expect(
        findings(
          `describe('non-spy mocks and using spies', () => {
             it('uses jest.fn and vi.fn without mutating existing objects', () => {
               const fnA = jest.fn();
               const fnB = vi.fn();
               fnA('a');
               fnB('b');
               expect(fnA).toHaveBeenCalledWith('a');
               expect(fnB).toHaveBeenCalledWith('b');
             });

             it('uses explicit resource management for spies', () => {
               using spy = vi.spyOn(api, 'fetch');
               api.fetch();
               expect(spy).toHaveBeenCalledTimes(1);
             });
           });`,
          [spyNotRestored],
        ),
      ).toEqual([]);
    });
  });
});

describe('uncleanedGlobalEnvMutation', () => {
  describe('positive cases', () => {
    it('flags uncleaned process.env mutations via assignment, delete, Object.assign, defineProperty, and Reflect', () => {
      const code = [
        "describe('env leaks', () => {",
        "  it('assigns and deletes process.env directly', () => {",
        "    process.env.NODE_ENV = 'production';",
        "    process.env['API_URL'] ??= 'http://localhost';",
        '    delete process.env.SECRET_TOKEN;',
        "    (process.env as Record<string, string>).EXTRA = '1';",
        "    globalThis.process.env.REGION = 'us-east';",
        '    expect(process.env.NODE_ENV).toBe("production");',
        '  });',
        '',
        "  it.each(['a'])('mutates via Object and Reflect helpers (%s)', (k) => {",
        "    Object.assign(process.env, { FOO: k, BAR: '2' });",
        '    Object.assign(process.env, dynamicVars);',
        "    Object.defineProperty(process.env, 'BAZ', { value: '3' });",
        "    Object.defineProperties(process.env, { QUX: { value: '4' } });",
        "    Reflect.set(process.env, 'REF_KEY', '5');",
        "    Reflect.deleteProperty(process.env, 'OLD_KEY');",
        "    process.env = { ...process.env, OVERRIDE: '6' };",
        '    expect(process.env.FOO).toBe(k);',
        '  });',
        '});',
      ].join('\n');

      const result = findings(code, [uncleanedGlobalEnvMutation]);

      expect(result).toHaveLength(12);
      expect(result.every((f) => f.rule === 'uncleaned-global-env-mutation')).toBe(true);
      expect(result.every((f) => f.severity === 'P2')).toBe(true);

      expect(result[0]?.line).toBe(3);
      expect(result[0]?.column).toBe(5);
      expect(result[0]?.message).toContain('process.env.NODE_ENV');
      expect(result[0]?.hint).toContain('afterEach()/afterAll()');

      expect(result[1]?.message).toContain('process.env.API_URL');
      expect(result[2]?.message).toContain('process.env.SECRET_TOKEN');
      expect(result[3]?.message).toContain('process.env.EXTRA');
      expect(result[4]?.message).toContain('process.env.REGION');
      expect(result[5]?.message).toContain('process.env.FOO, process.env.BAR');
      expect(result[6]?.message).toContain('process.env');
      expect(result[7]?.message).toContain('process.env.BAZ');
      expect(result[8]?.message).toContain('process.env.QUX');
      expect(result[9]?.message).toContain('process.env.REF_KEY');
      expect(result[10]?.message).toContain('process.env.OLD_KEY');
      expect(result[11]?.message).toContain('process.env');
    });

    it('flags uncleaned globalThis, global, window, process.chdir, and built-in prototype monkey-patches', () => {
      const code = [
        "describe('global, chdir, and prototype leaks', () => {",
        "  it('mutates global hosts without cleanup', () => {",
        '    globalThis.fetch = vi.fn();',
        '    global.crypto = mockCrypto;',
        '    window.matchMedia = mockMatchMedia;',
        "    globalThis['__FLAG__'] = true;",
        '    (globalThis as Record<string, number>).counter++;',
        '    delete globalThis.oldFlag;',
        '    globalThis.console.error = vi.fn();',
        '    globalThis[dynamicKey] = 1;',
        '    Object.assign(globalThis, { customGlobal: 42 });',
        '    expect(globalThis.fetch).toBeDefined();',
        '  });',
        '',
        "  it('changes cwd and patches built-in prototypes without restoration', () => {",
        "    process.chdir('/tmp/work');",
        "    globalThis.process.chdir('/tmp/other');",
        '    Array.prototype.customFind = () => null;',
        "    String.prototype['customTrim'] = () => '';",
        '    delete Date.prototype.toISOString;',
        '    Object.assign(Array.prototype, { lastItem: () => null });',
        "    Object.defineProperty(Promise.prototype, 'tap', { value: () => {} });",
        '    Object.setPrototypeOf(Map.prototype, customProto);',
        '    globalThis.Set.prototype.union = () => new Set();',
        '    Intl.DateTimeFormat.prototype.customFmt = () => "";',
        '    expect(process.cwd()).toBeDefined();',
        '  });',
        '});',
      ].join('\n');

      const result = findings(code, [uncleanedGlobalEnvMutation]);

      expect(result).toHaveLength(19);
      expect(result.every((f) => f.rule === 'uncleaned-global-env-mutation')).toBe(true);
      expect(result.some((f) => f.message.includes('globalThis.fetch'))).toBe(true);
      expect(result.some((f) => f.message.includes('global.crypto'))).toBe(true);
      expect(result.some((f) => f.message.includes('window.matchMedia'))).toBe(true);
      expect(result.some((f) => f.message.includes('process.chdir(...)'))).toBe(true);
      expect(result.some((f) => f.message.includes('Array.prototype.customFind'))).toBe(true);
      expect(result.some((f) => f.message.includes('String.prototype.customTrim'))).toBe(true);
      expect(result.some((f) => f.message.includes('Promise.prototype.tap'))).toBe(true);
      expect(result.some((f) => f.message.includes('Set.prototype.union'))).toBe(true);
      expect(result.some((f) => f.message.includes('Intl.DateTimeFormat.prototype.customFmt'))).toBe(
        true,
      );
    });

    it('flags uncleaned mutations inside beforeEach, beforeAll, before, and test.beforeEach hooks', () => {
      const result = findings(
        `describe('hook leaks', () => {
           function setupHookEnv() {
             process.env.HELPER_FLAG = 'on';
           }
           beforeEach(setupHookEnv);
           beforeEach(() => {
             process.env.FEATURE_A = '1';
           });
           beforeAll(() => {
             globalThis.APP_BOOTED = true;
           });
           before(() => {
             process.chdir('/tmp');
           });
           test.beforeEach(() => {
             Array.prototype.extra = () => 1;
           });
           it('runs assertions', () => {
             expect(process.env.FEATURE_A).toBe('1');
           });
         });`,
        [uncleanedGlobalEnvMutation],
      );

      expect(result).toHaveLength(5);
      expect(result[0]?.message).toContain('Hook "beforeEach"');
      expect(result[0]?.message).toContain('process.env.HELPER_FLAG');
      expect(result[1]?.message).toContain('process.env.FEATURE_A');
      expect(result[2]?.message).toContain('Hook "beforeAll"');
      expect(result[2]?.message).toContain('globalThis.APP_BOOTED');
      expect(result[3]?.message).toContain('Hook "before"');
      expect(result[3]?.message).toContain('process.chdir(...)');
      expect(result[4]?.message).toContain('Array.prototype.extra');
    });

    it('flags partial cleanup, mismatched finally targets, sibling-only hooks, restoreAllMocks-only, and unguarded inline restores', () => {
      const partialResult = findings(
        `describe('partial cleanup', () => {
           afterEach(() => {
             delete process.env.CLEAN_KEY;
             vi.restoreAllMocks();
           });

           it('cleans only one of two mutated keys', () => {
             process.env.CLEAN_KEY = 'ok';
             process.env.LEAKED_KEY = 'oops';
             Array.prototype.leakedMethod = () => {};
             expect(process.env.CLEAN_KEY).toBe('ok');
           });
         });`,
        [uncleanedGlobalEnvMutation],
      );
      expect(partialResult).toHaveLength(2);
      expect(partialResult[0]?.message).toContain('process.env.LEAKED_KEY');
      expect(partialResult[1]?.message).toContain('Array.prototype.leakedMethod');

      const mismatchedScopeAndTry = findings(
        `describe('sibling', () => {
           afterEach(() => {
             delete process.env.SIBLING_KEY;
           });
           it('clean in sibling', () => {
             process.env.SIBLING_KEY = '1';
             expect(process.env.SIBLING_KEY).toBe('1');
           });
         });

         describe('unprotected', () => {
           it('has mismatched finally, catch-only cleanup, and non-finally inline restore', () => {
             try {
               process.env.MISSING_FINALLY = '1';
               expect(1).toBe(1);
             } finally {
               delete process.env.OTHER_KEY;
             }

             try {
               process.env.CATCH_ONLY = '1';
               expect(1).toBe(1);
             } catch {
               delete process.env.CATCH_ONLY;
             }

             const prev = process.env.INLINE_NO_FINALLY;
             process.env.INLINE_NO_FINALLY = 'temp';
             expect(process.env.INLINE_NO_FINALLY).toBe('temp');
             process.env.INLINE_NO_FINALLY = prev;
           });
         });`,
        [uncleanedGlobalEnvMutation],
      );
      expect(mismatchedScopeAndTry).toHaveLength(3);
      expect(mismatchedScopeAndTry.map((f) => f.message)).toEqual([
        expect.stringContaining('process.env.MISSING_FINALLY'),
        expect.stringContaining('process.env.CATCH_ONLY'),
        expect.stringContaining('process.env.INLINE_NO_FINALLY'),
      ]);

      const unstubEnvsOnlyForNonEnv = findings(
        `describe('wrong unstub helper', () => {
           afterEach(() => {
             vi.unstubAllEnvs();
           });
           it('mutates non-env globals', () => {
             globalThis.fetch = vi.fn();
             process.chdir('/tmp');
             expect(globalThis.fetch).toBeDefined();
           });
         });`,
        [uncleanedGlobalEnvMutation],
      );
      expect(unstubEnvsOnlyForNonEnv).toHaveLength(2);
    });
  });

  describe('safe patterns (no false positives)', () => {
    it('accepts afterEach, afterAll, after, and parent suite cleanup hooks including helper callbacks', () => {
      expect(
        findings(
          `describe('parent suite cleanup', () => {
             const origFetch = globalThis.fetch;
             const origSlice = Array.prototype.slice;
             let prevCwd = '';

             function restoreSuiteGlobals() {
               delete process.env.DYNAMIC_FLAG;
               global.fetch = origFetch;
               Array.prototype.slice = origSlice;
             }

             beforeEach(() => {
               prevCwd = process.cwd();
               process.chdir('/tmp');
             });

             afterEach(restoreSuiteGlobals);

             after(() => {
               process.chdir(prevCwd);
             });

             describe('nested suite', () => {
               it('mutates cleaned targets safely', () => {
                 process.env.DYNAMIC_FLAG = '1';
                 globalThis.fetch = vi.fn();
                 Array.prototype.slice = () => [];
                 expect(globalThis.fetch).toBeDefined();
               });
             });
           });`,
          [uncleanedGlobalEnvMutation],
        ),
      ).toEqual([]);

      expect(
        findings(
          `describe('beforeAll and afterAll pairing', () => {
             beforeAll(() => {
               Object.defineProperty(globalThis, 'localStorage', {
                 value: mockStorage,
                 configurable: true,
               });
               Object.assign(process.env, { PORT: '8080', HOST: 'localhost' });
             });

             afterAll(() => {
               Reflect.deleteProperty(globalThis, 'localStorage');
               delete process.env.PORT;
               delete process.env.HOST;
             });

             it('reads configured globals', () => {
               expect(process.env.PORT).toBe('8080');
             });
           });`,
          [uncleanedGlobalEnvMutation],
        ),
      ).toEqual([]);
    });

    it('accepts vi.unstubAllEnvs, vi.unstubAllGlobals, jest.resetModules, and saved snapshot restoration', () => {
      expect(
        findings(
          `describe('vitest unstub hooks', () => {
             afterEach(vi.unstubAllEnvs);
             afterEach(() => {
               vi.unstubAllGlobals();
             });

             it('mutates env and global with unstub hooks', () => {
               process.env.TOKEN = 'xyz';
               window.matchMedia = vi.fn();
               expect(process.env.TOKEN).toBe('xyz');
             });
           });

           describe('jest OLD_ENV and resetModules pattern', () => {
             const OLD_ENV = process.env;

             beforeEach(() => {
               jest.resetModules();
               process.env = { ...OLD_ENV };
             });

             afterAll(() => {
               process.env = OLD_ENV;
             });

             it('sets env var safely inside suite', () => {
               process.env.SERVICE_URL = 'https://local.test';
               expect(process.env.SERVICE_URL).toContain('local.test');
             });
           });

           describe('afterEach resetModules and destructuring snapshot', () => {
             const { NODE_ENV: prevNodeEnv } = process.env;
             const origEnvClone = Object.assign({}, process.env);

             afterEach(() => {
               jest.resetModules();
               Object.assign(process.env, origEnvClone);
               if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
               else process.env.NODE_ENV = prevNodeEnv;
             });

             it('overrides env safely', () => {
               process.env.NODE_ENV = 'staging';
               process.env.EXTRA = 'true';
               expect(process.env.NODE_ENV).toBe('staging');
             });
           });`,
          [uncleanedGlobalEnvMutation],
        ),
      ).toEqual([]);
    });

    it('accepts try..finally rollbacks, descriptor restoration, local finally helpers, and dynamic loop cleanup', () => {
      expect(
        findings(
          `describe('try finally rollbacks', () => {
             it('restores env, cwd, global, and prototype in finally blocks', () => {
               const prevMode = process.env.MODE;
               const prevCwd = process.cwd();
               const atDesc = Object.getOwnPropertyDescriptor(Array.prototype, 'at');
               const { console: origConsole } = globalThis;
               function restoreEnv() {
                 if (prevMode === undefined) delete process.env.MODE;
                 else process.env.MODE = prevMode;
               }

               try {
                 process.env.MODE = 'ci';
                 process.chdir('/tmp');
                 globalThis.console.warn = vi.fn();
                 if (atDesc) {
                   Object.defineProperty(Array.prototype, 'at', { value: () => 'x' });
                 }
                 expect(process.env.MODE).toBe('ci');
               } finally {
                 restoreEnv();
                 process.chdir(prevCwd);
                 globalThis.console = origConsole;
                 if (atDesc) {
                   Object.defineProperty(Array.prototype, 'at', atDesc);
                 }
               }
             });
           });

           describe('dynamic key cleanup loop', () => {
             const addedKeys: string[] = [];
             afterEach(() => {
               for (const key of addedKeys) {
                 delete process.env[key];
                 delete globalThis[key];
                 delete (Array.prototype as Record<string, unknown>)[key];
               }
             });
             it('adds dynamic env and global entries', () => {
               process.env['DYN_A'] = '1';
               globalThis.dynProp = '2';
               Array.prototype.dynHelper = () => 3;
               expect(process.env['DYN_A']).toBe('1');
             });
           });`,
          [uncleanedGlobalEnvMutation],
        ),
      ).toEqual([]);
    });

    it('accepts managed vi.stubEnv/vi.stubGlobal/spyOn, reads, local copies, and shadowed identifiers', () => {
      expect(
        findings(
          `import { process as mockProcess } from './mock-process';

           describe('managed APIs, reads, and shadows', () => {
             it('uses managed Vitest and Jest helpers', () => {
               vi.stubEnv('API_URL', 'https://mock.local');
               vi.stubGlobal('fetch', vi.fn());
               const envSpy = vi.spyOn(process.env, 'NODE_ENV', 'get');
               const fetchSpy = jest.spyOn(globalThis, 'fetch');
               const mapSpy = vi.spyOn(Array.prototype, 'map');
               expect(envSpy).toBeDefined();
               expect(fetchSpy).toBeDefined();
               expect(mapSpy).toBeDefined();
             });

             it('performs non-mutating reads and clones safely', () => {
               const current = process.env.NODE_ENV;
               const copy = { ...process.env };
               copy.NODE_ENV = 'test';
               const merged = Object.assign({}, process.env, { PORT: '3000' });
               const sliced = Array.prototype.slice.call([1, 2, 3]);
               expect(current).toBeDefined();
               expect(merged.PORT).toBe('3000');
               expect(sliced).toEqual([1, 2, 3]);
               expect(globalThis.Date.now()).toBeGreaterThan(0);
             });

             it('ignores locally shadowed globals, custom classes, and mocked process imports', () => {
               const window = { location: { href: '' } };
               window.location.href = 'https://example.test';
               class CustomWidget {
                 render() {
                   return 'ok';
                 }
               }
               CustomWidget.prototype.render = () => 'patched';
               mockProcess.env.LOCAL = '1';
               expect(window.location.href).toContain('example');
             });
           });`,
          [uncleanedGlobalEnvMutation],
        ),
      ).toEqual([]);
    });
  });
});

describe('hardcodedSleepInTest', () => {
  it('flags new Promise((resolve) => setTimeout(resolve, N)) with positive delay', () => {
    const result = findings(
      `
        it('waits for background sync', async () => {
          await new Promise((resolve) => setTimeout(resolve, 500));
          expect(synced).toBe(true);
        });
      `,
      [hardcodedSleepInTest],
    );
    expect(result).toHaveLength(1);
    expect(result[0]?.rule).toBe('hardcoded-sleep-in-test');
    expect(result[0]?.severity).toBe('P2');
    expect(result[0]?.message).toContain('500ms');
  });

  it('flags sleep(N), delay(N), wait(N), page.waitForTimeout(N), cy.wait(N), and timers.setTimeout(N)', () => {
    const result = findings(
      `
        it('uses hardcoded sleeps', async () => {
          await sleep(1000);
          await delay(2 * 500);
          await wait(250);
          await page.waitForTimeout(300);
          cy.wait(400);
          await timers.setTimeout(150);
          expect(ready).toBe(true);
        });
      `,
      [hardcodedSleepInTest],
    );
    expect(result).toHaveLength(6);
    expect(result.every((f) => f.rule === 'hardcoded-sleep-in-test')).toBe(true);
  });

  it('ignores 0ms macrotask flushes, cy.wait("@alias"), wait(() => ...), and files with fake timers', () => {
    const flushResult = findings(
      `
        it('flushes microtasks and waits on network alias', async () => {
          await new Promise((r) => setTimeout(r, 0));
          cy.wait('@getUsers');
          await wait(() => expect(loaded).toBe(true));
          expect(loaded).toBe(true);
        });
      `,
      [hardcodedSleepInTest],
    );
    expect(flushResult).toHaveLength(0);

    const fakeTimerResult = findings(
      `
        jest.useFakeTimers();
        it('uses fake timers cleanly', async () => {
          await sleep(500);
          expect(ready).toBe(true);
        });
      `,
      [hardcodedSleepInTest],
    );
    expect(fakeTimerResult).toHaveLength(0);
  });
});

describe('RULE_CATALOG & getRuleById', () => {
  it('registers all 32 AST rules with unique IDs aligned with rules array', () => {
    expect(RULE_CATALOG).toHaveLength(32);
    expect(rules).toHaveLength(32);

    const ids = RULE_CATALOG.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(32);
    expect(RULE_CATALOG.map((entry) => entry.rule)).toEqual(rules);
  });

  it('resolves rules by kebab-case ID and returns undefined for unknown IDs', () => {
    expect(getRuleById('swallowed-assertion-error')).toBe(swallowedAssertionError);
    expect(getRuleById('async-callback-in-sync-iterator')).toBe(asyncCallbackInSyncIterator);
    expect(getRuleById('non-deterministic-test-input')).toBe(nonDeterministicTestInput);
    expect(getRuleById('shared-mutable-test-state')).toBe(sharedMutableTestState);
    expect(getRuleById('async-test-with-done-callback')).toBe(asyncTestWithDoneCallback);
    expect(getRuleById('weak-mock-call-assertion')).toBe(weakMockCallAssertion);
    expect(getRuleById('early-return-before-assertion')).toBe(earlyReturnBeforeAssertion);
    expect(getRuleById('mutable-clock-without-fake-timers')).toBe(mutableClockWithoutFakeTimers);
    expect(getRuleById('unawaited-testing-library-async')).toBe(unawaitedTestingLibraryAsync);
    expect(getRuleById('broad-error-assertion')).toBe(broadErrorAssertion);
    expect(getRuleById('unverified-loop-assertion')).toBe(unverifiedLoopAssertion);
    expect(getRuleById('spy-not-restored')).toBe(spyNotRestored);
    expect(getRuleById('uncleaned-global-env-mutation')).toBe(uncleanedGlobalEnvMutation);
    expect(exportedUncleanedGlobalEnvMutation).toBe(uncleanedGlobalEnvMutation);
    expect(getRuleById('negated-to-throw-with-argument')).toBe(negatedToThrowWithArgument);
    expect(getRuleById('hardcoded-sleep-in-test')).toBe(hardcodedSleepInTest);
    expect(exportedHardcodedSleepInTest).toBe(hardcodedSleepInTest);
    expect(getRuleById('no-assertion')).toBe(noAssertion);
    expect(getRuleById('non-existent-rule')).toBeUndefined();
  });
});

