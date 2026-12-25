// The pilot findings' out doc (#1981): what a pilot's trial found, keyed by the points of its scope.
// Pure: plain documents.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { attemptLimits } from '../../src/brewers/attempt-session.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import {
  findingsOf,
  PILOT_FINDINGS,
  PilotFindingsOutDoc,
} from '../../src/schemas/pilot-findings.ts';
import { readDoc } from '../../src/schemas/read.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { findingsDoc } from '../helpers/pilot-findings.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const finding = (point: number, fields: Record<string, unknown> = {}) => ({
  point,
  text: `The cache on route ${point} saves a third of the time`,
  ...fields,
});
const doc = (fields: Record<string, unknown> = {}) => findingsDoc([finding(1), finding(2)], fields);

/** The paths of the issues the schema finds in `value`, as dotted text; none when it is valid. */
const issuePaths = (value: unknown): string[] => {
  const read = PilotFindingsOutDoc.safeParse(value);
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
const points = (count: number) => Array.from({ length: count }, (_, i) => finding(i + 1));

describe('the pilot findings out doc (#1981)', () => {
  it('is the out doc of a brewer whose schema is pilotFindings', () => {
    const text = brewerText('prober', { output: { doc: 'findings.md', schema: PILOT_FINDINGS } });
    const read = readDoc(text, BrewerFrontmatter);
    assert.ok(read.valid, read.valid ? '' : read.reason);
    // Compared by identity: a diff of two schemas would print their whole trees.
    assert.ok(
      (attemptLimits({ brewer: read.frontmatter }).outDoc.schema as unknown) ===
        PilotFindingsOutDoc,
      'the attempt does not read the out doc with the pilotFindings schema',
    );
  });

  it('accepts a done trial with a finding for each point it names', () => {
    assert.deepEqual(issuePaths(doc()), []);
  });

  it('accepts a finding of several lines', () => {
    assert.deepEqual(issuePaths(doc({ findings: [finding(1, { text: 'one\n\ntwo' })] })), []);
  });

  it('refuses a finding that names no point', () => {
    refusedAt(doc({ findings: [without(finding(1), 'point')] }), 'findings.0.point');
  });

  it('refuses a finding without its text', () => {
    refusedAt(doc({ findings: [without(finding(1), 'text')] }), 'findings.0.text');
  });

  it('refuses a finding whose text is empty', () => {
    refusedAt(doc({ findings: [finding(1, { text: '' })] }), 'findings.0.text');
  });

  for (const [what, point] of [
    ['zero', 0],
    ['no whole number', 1.5],
    ['past the 20 points a scope lists', 21],
  ] as const) {
    it(`refuses a point that is ${what}`, () => {
      refusedAt(doc({ findings: [finding(point)] }), 'findings.0.point');
    });
  }

  it('refuses two findings for one point', () => {
    refusedAt(doc({ findings: [finding(1), finding(1, { text: 'another' })] }), 'findings');
  });

  it('takes a finding for each of 20 points', () => {
    assert.deepEqual(issuePaths(doc({ findings: points(20) })), []);
  });

  // The cap as a number, not the schema's constant, which would move with it.
  it("takes a finding's text of 2000 characters and refuses one more", () => {
    assert.deepEqual(issuePaths(doc({ findings: [finding(1, { text: 'x'.repeat(2000) })] })), []);
    refusedAt(doc({ findings: [finding(1, { text: 'x'.repeat(2001) })] }), 'findings.0.text');
  });

  it('refuses a done trial with no findings field', () => {
    refusedAt(without(doc(), 'findings'), 'findings');
  });

  it('refuses a done trial with an empty list of findings', () => {
    refusedAt(doc({ findings: [] }), 'findings');
  });

  it('takes a blocked trial with no finding', () => {
    const blocked = {
      status: 'blocked',
      summary: 'No scope to try',
      assumptions: [],
      blockerKind: 'environment',
    };
    assert.deepEqual(issuePaths(blocked), []);
  });

  it('reads the findings of a done trial and none of a blocked trial that lists some', () => {
    const findings = [finding(1), finding(2)];
    const blocked = doc({ status: 'blocked', blockerKind: 'environment' });
    assert.deepEqual(findingsOf(doc()), findings);
    // The schema takes the blocked document, so only its status keeps its findings unread.
    assert.deepEqual(issuePaths(blocked), []);
    assert.equal(findingsOf(blocked), undefined);
  });

  it('is, as pilotFindings, a schema no brewer may declare output.fields under', () => {
    const loaded = loadRecipes({
      recipes: [
        {
          path: 'recipes/pilot.jsonc',
          text: recipeText('pilot', [brewerStep('trial', 'prober')]),
        },
      ],
      brewers: [
        {
          path: 'brewers/prober.md',
          text: brewerText('prober', {
            output: {
              doc: 'findings.md',
              schema: PILOT_FINDINGS,
              fields: { risky: { type: 'boolean' } },
            },
          }),
        },
      ],
    });
    assert.match(
      loaded.valid ? '' : loaded.problems.join('\n'),
      /declares output\.fields under the out-doc schema "pilotFindings"/,
    );
  });
});
