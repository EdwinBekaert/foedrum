// The pilot scope's out doc (#1981): the numbered points of a pilot's scope, each with its token
// hint. Pure: plain documents.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { attemptLimits } from '../../src/brewers/attempt-session.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { PILOT_SCOPE, PilotScopeOutDoc, scopeOf } from '../../src/schemas/pilot-scope.ts';
import { readDoc } from '../../src/schemas/read.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const point = (number: number, fields: Record<string, unknown> = {}) => ({
  number,
  text: `Try the cache on route ${number}`,
  tokenHint: 'about 40k',
  ...fields,
});
const doc = (fields: Record<string, unknown> = {}) => ({
  status: 'done',
  summary: 'Scoped the pilot',
  assumptions: [],
  points: [point(1), point(2)],
  ...fields,
});

/** The paths of the issues the schema finds in `value`, as dotted text; none when it is valid. */
const issuePaths = (value: unknown): string[] => {
  const read = PilotScopeOutDoc.safeParse(value);
  return read.success ? [] : read.error.issues.map((issue) => issue.path.join('.'));
};
/** Asserts `value` is refused, and only at the field `at`. */
const refusedAt = (value: unknown, at: string): void => {
  const paths = issuePaths(value);
  assert.ok(
    paths.length > 0 && paths.every((path) => path === at || path.startsWith(`${at}.`)),
    `${JSON.stringify(value)}: issues at [${paths}], not at ${at}`,
  );
};
const without = (value: Record<string, unknown>, field: string): Record<string, unknown> =>
  Object.fromEntries(Object.entries(value).filter(([name]) => name !== field));
const numbered = (count: number) => Array.from({ length: count }, (_, i) => point(i + 1));

describe('the pilot scope out doc (#1981)', () => {
  it('is the out doc of a brewer whose schema is pilotScope', () => {
    const text = brewerText('scoper', { output: { doc: 'scope.md', schema: PILOT_SCOPE } });
    const read = readDoc(text, BrewerFrontmatter);
    assert.ok(read.valid, read.valid ? '' : read.reason);
    // Compared by identity: a diff of two schemas would print their whole trees.
    assert.ok(
      (attemptLimits({ brewer: read.frontmatter }).outDoc.schema as unknown) === PilotScopeOutDoc,
      'the attempt does not read the out doc with the pilotScope schema',
    );
  });

  it('accepts a done scope of numbered points, each with its token hint', () => {
    assert.deepEqual(issuePaths(doc()), []);
  });

  it('refuses a point without a token hint', () => {
    refusedAt(doc({ points: [point(1), without(point(2), 'tokenHint')] }), 'points.1.tokenHint');
  });

  it('refuses a point whose token hint is empty', () => {
    refusedAt(doc({ points: [point(1, { tokenHint: '' })] }), 'points.0.tokenHint');
  });

  it('refuses a point without its text', () => {
    refusedAt(doc({ points: [without(point(1), 'text')] }), 'points.0.text');
  });

  it('refuses a point without its number', () => {
    refusedAt(doc({ points: [without(point(1), 'number')] }), 'points.0.number');
  });

  for (const [what, numbers] of [
    ['that do not start at 1', [2, 3]],
    ['with a gap', [1, 3]],
    ['used twice', [1, 1]],
    ['out of order', [2, 1]],
  ] as const) {
    it(`refuses numbers ${what}`, () => {
      refusedAt(doc({ points: numbers.map((number) => point(number)) }), 'points');
    });
  }

  it('refuses a done scope with no points field', () => {
    refusedAt(without(doc(), 'points'), 'points');
  });

  it('refuses a done scope with an empty list of points', () => {
    refusedAt(doc({ points: [] }), 'points');
  });

  it('takes a blocked scope with no point', () => {
    const blocked = {
      status: 'blocked',
      summary: 'No order to scope',
      assumptions: [],
      blockerKind: 'environment',
    };
    assert.deepEqual(issuePaths(blocked), []);
  });

  it('counts a scope that is not done as no scope, though it lists points', () => {
    const blocked = doc({ status: 'blocked', blockerKind: 'environment' });
    assert.deepEqual(issuePaths(blocked), []);
    assert.equal(scopeOf(blocked), undefined);
    assert.deepEqual(scopeOf(doc()), [point(1), point(2)]);
  });

  for (const field of ['text', 'tokenHint'] as const) {
    for (const [what, value] of [
      ['a line break', 'one\ntwo'],
      ['a terminal escape', 'one\u001b[2Jtwo'],
    ] as const) {
      it(`refuses ${what} in a point's ${field}`, () => {
        refusedAt(doc({ points: [point(1, { [field]: value })] }), `points.0.${field}`);
      });
    }
  }

  // The caps as numbers, not the schema's constants, which would move with them.
  it('takes 20 points and refuses 21', () => {
    assert.deepEqual(issuePaths(doc({ points: numbered(20) })), []);
    refusedAt(doc({ points: numbered(21) }), 'points');
  });

  for (const [field, most] of [
    ['text', 300],
    ['tokenHint', 100],
  ] as const) {
    it(`takes a point's ${field} of ${most} characters and refuses one more`, () => {
      assert.deepEqual(issuePaths(doc({ points: [point(1, { [field]: 'x'.repeat(most) })] })), []);
      refusedAt(
        doc({ points: [point(1, { [field]: 'x'.repeat(most + 1) })] }),
        `points.0.${field}`,
      );
    });
  }

  it('is a schema no brewer may declare output.fields under', () => {
    const loaded = loadRecipes({
      recipes: [
        {
          path: 'recipes/spike.jsonc',
          text: recipeText('spike', [brewerStep('formulate', 'scoper')]),
        },
      ],
      brewers: [
        {
          path: 'brewers/scoper.md',
          text: brewerText('scoper', {
            output: {
              doc: 'scope.md',
              schema: PILOT_SCOPE,
              fields: { risky: { type: 'boolean' } },
            },
          }),
        },
      ],
    });
    assert.match(
      loaded.valid ? '' : loaded.problems.join('\n'),
      /declares output\.fields under the out-doc schema "pilotScope"/,
    );
  });
});
