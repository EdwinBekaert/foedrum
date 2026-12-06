// A recipe with a Blender step as the engine loads it (#1402): the step runs only when a route
// sends the batch to it, the conflict routes of green and of the open pull request go to it with
// rounds of their own, and a recipe without the step keeps its routes.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Attempt, type Batch, fold } from '../../src/engine/fold.ts';
import { type BreweryFiles, loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Recipe } from '../../src/engine/recipes.ts';
import type { ScheduleRoute } from '../../src/schemas/events.ts';
import { attemptEvents } from '../helpers/attempt-events.ts';
import { recipeText, writerFile } from '../helpers/brewery-files.ts';

const implement = { id: 'implement', brewer: 'cellarman' };
const blend = { id: 'blend', brewer: 'blender', model: 'strong', onlyWhenSent: true };
const OPEN = 'open-pull-request';

const files = (steps: readonly unknown[]): BreweryFiles => ({
  recipes: [{ path: 'recipes/pint.jsonc', text: recipeText('pint', steps, { testFirst: false }) }],
  brewers: [writerFile('cellarman'), writerFile('blender')],
});

const withBlender = (): readonly unknown[] => [
  implement,
  blend,
  {
    id: 'green',
    check: 'test',
    onFail: { goto: 'implement', maxRounds: 2 },
    onConflict: { goto: 'blend', maxRounds: 3 },
  },
  {
    action: 'openPullRequest',
    onPullRequestFail: { goto: 'implement', maxRounds: 2 },
    onConflict: { goto: 'blend', maxRounds: 3 },
  },
];

const pintOf = (steps: readonly unknown[]): Recipe => {
  const result = loadRecipes(files(steps));
  assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
  const found = result.recipes.find('pint');
  assert.ok(found !== undefined);
  return found;
};

const D = '2026-10-16T10:00:00.000Z';
const tip = 'e'.repeat(40);
const head = 'c'.repeat(40);
const pullRequest = 'https://github.com/acme/api/pull/12';
const ofGreen: ScheduleRoute = { from: 'green', why: 'failed', cause: { kind: 'conflict', tip } };
const ofChecks: ScheduleRoute = { from: 'green', why: 'failed' };
const ofOpen: ScheduleRoute = {
  from: OPEN,
  why: 'pull_request',
  pullRequest,
  head,
  cause: 'conflict',
  tip,
};
const ofOpenChecks: ScheduleRoute = { from: OPEN, why: 'pull_request', pullRequest, head };

/** `stepId` scheduled first by the line, then once along each of `routes`, each finished. */
const sentTo = (stepId: string, routes: readonly ScheduleRoute[]) =>
  [
    stepId,
    {
      id: stepId,
      inputs: [],
      attempts: new Map(
        [undefined, ...routes].map((route, i): [number, Attempt] => [
          i + 1,
          {
            phase: 'finished',
            finishedAt: '2026-10-15T12:00:00.000Z',
            startedAt: '2026-10-15T12:00:00.000Z',
            attempt: i + 1,
            deadlineAt: D,
            outcome: { kind: 'succeeded', output: null },
            ...(route === undefined ? {} : { route }),
          },
        ]),
      ),
    },
  ] as const;

const batchOf = (...sent: ReturnType<typeof sentTo>[]): Batch => ({
  id: '12-1',
  issue: 12,
  lane: { kind: 'brewing' },
  rewinds: [],
  steps: new Map(sent),
});

describe('loadRecipes: a Blender step that runs only when a route sends the batch (#1402)', () => {
  it('loads a recipe with the step, which no other step needs to name', () => {
    const result = loadRecipes(files(withBlender()));
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
  });

  it('passes the step over in the normal order, as a step its when skips', () => {
    const pint = pintOf(withBlender());
    assert.equal(typeof pint.skip(batchOf(), 'blend'), 'string');
    assert.equal(pint.skip(batchOf(), 'implement'), undefined);
    assert.equal(pint.skip(batchOf(), 'green'), undefined);
  });

  it('keeps the step in the line between the step before it and green', () => {
    const pint = pintOf(withBlender());
    assert.deepEqual(pint.steps, ['implement', 'blend', 'green', OPEN]);
    assert.deepEqual(pint.after(batchOf(), 'implement'), { kind: 'step', stepId: 'blend' });
    assert.deepEqual(pint.after(batchOf(), 'blend'), { kind: 'step', stepId: 'green' });
  });

  it('merges the base at green, never at the Blender (ADR 0164)', () => {
    const pint = pintOf(withBlender());
    assert.deepEqual(
      ['implement', 'blend', 'green', OPEN].map((id) => pint.mergesBase(id)),
      [false, false, true, false],
    );
  });
});

describe('loadRecipes: the conflict routes of green and of the open pull request (#1402)', () => {
  it('goes from green and from the open pull request to the Blender, with the rounds the recipe names', () => {
    const pint = pintOf(withBlender());
    assert.equal(pint.routesTo('green', 'conflict'), 'blend');
    assert.equal(pint.routesTo(OPEN, 'conflict'), 'blend');
    assert.equal(pint.maxRounds('green', 'conflict'), 3);
    assert.equal(pint.maxRounds(OPEN, 'conflict'), 3);
  });

  it("leaves green's failing-check route and the pull request's failing-check route as they are", () => {
    const pint = pintOf(withBlender());
    assert.equal(pint.routesTo('green', 'failed'), 'implement');
    assert.equal(pint.maxRounds('green', 'failed'), 2);
    assert.equal(pint.routesTo(OPEN, 'pull_request'), 'implement');
    assert.equal(pint.maxRounds(OPEN, 'pull_request'), 2);
  });

  it("counts green's conflict rounds apart from the failing checks' rounds", () => {
    const pint = pintOf(withBlender());
    // Two rounds back to implement for failed checks, none for a conflict.
    const failedTwice = batchOf(sentTo('implement', [ofChecks, ofChecks]));
    assert.equal(pint.rounds(failedTwice, 'green', 'failed'), 2);
    assert.equal(pint.rounds(failedTwice, 'green', 'conflict'), 0);
    assert.equal(pint.loopBack(failedTwice, 'green', 'failed'), undefined);
    assert.equal(pint.loopBack(failedTwice, 'green', 'conflict'), 'blend');
    // Two rounds to the Blender for a conflict, none for failed checks.
    const conflictedTwice = batchOf(sentTo('blend', [ofGreen, ofGreen]));
    assert.equal(pint.rounds(conflictedTwice, 'green', 'conflict'), 2);
    assert.equal(pint.rounds(conflictedTwice, 'green', 'failed'), 0);
    assert.equal(pint.loopBack(conflictedTwice, 'green', 'failed'), 'implement');
    assert.equal(pint.loopBack(conflictedTwice, 'green', 'conflict'), 'blend');
  });

  it("stops green's conflict rounds at their own maxRounds", () => {
    const pint = pintOf(withBlender());
    const used = (rounds: number) => batchOf(sentTo('blend', Array(rounds).fill(ofGreen)));
    assert.deepEqual(
      [0, 1, 2, 3].map((rounds) => pint.loopBack(used(rounds), 'green', 'conflict')),
      ['blend', 'blend', 'blend', undefined],
    );
  });

  it("counts the open pull request's conflict rounds apart from its failing checks' rounds", () => {
    const pint = pintOf(withBlender());
    const checksTwice = batchOf(sentTo('implement', [ofOpenChecks, ofOpenChecks]));
    assert.equal(pint.rounds(checksTwice, OPEN, 'pull_request'), 2);
    assert.equal(pint.rounds(checksTwice, OPEN, 'conflict'), 0);
    assert.equal(pint.loopBack(checksTwice, OPEN, 'pull_request'), undefined);
    assert.equal(pint.loopBack(checksTwice, OPEN, 'conflict'), 'blend');
    const conflicted = batchOf(sentTo('blend', [ofOpen, ofOpen]));
    assert.equal(pint.rounds(conflicted, OPEN, 'conflict'), 2);
    assert.equal(pint.rounds(conflicted, OPEN, 'pull_request'), 0);
    assert.equal(pint.loopBack(conflicted, OPEN, 'pull_request'), 'implement');
  });

  it("gives green's conflict route its rounds again in each pass, once the pull request's fix brought the batch back (ADR 0461)", () => {
    const pint = pintOf(withBlender());
    // All three conflict rounds used in the first pass through green, then the pull request's
    // failing checks sent the batch back to implement and through green again.
    const batch = fold([
      { type: 'batch.ordered', batchId: '12-1', order: { issue: 12 }, routeBy: D },
      {
        type: 'batch.recipe_chosen',
        batchId: '12-1',
        recipe: 'pint',
        reason: 'label',
        source: 'label',
      },
      ...attemptEvents('implement', 1),
      ...attemptEvents('green', 1),
      ...attemptEvents('blend', 1, ofGreen),
      ...attemptEvents('green', 2),
      ...attemptEvents('blend', 2, ofGreen),
      ...attemptEvents('green', 3),
      ...attemptEvents('blend', 3, ofGreen),
      ...attemptEvents('green', 4),
      ...attemptEvents(OPEN, 1),
      ...attemptEvents('implement', 2, ofOpenChecks),
      ...attemptEvents('green', 5),
    ]).batches.get('12-1');
    assert.ok(batch !== undefined);
    assert.equal(pint.rounds(batch, 'green', 'conflict'), 0);
    assert.equal(pint.loopBack(batch, 'green', 'conflict'), 'blend');
  });

  it('stops the pull request conflict rounds at their own maxRounds', () => {
    const pint = pintOf(withBlender());
    const used = (rounds: number) => batchOf(sentTo('blend', Array(rounds).fill(ofOpen)));
    assert.deepEqual(
      [2, 3].map((rounds) => pint.loopBack(used(rounds), OPEN, 'conflict')),
      ['blend', undefined],
    );
  });
});

describe('loadRecipes: a recipe without a Blender step keeps its routes (#1402)', () => {
  const plain = (): Recipe =>
    pintOf([
      implement,
      { id: 'green', check: 'test', onFail: { goto: 'implement', maxRounds: 2 } },
      { action: 'openPullRequest', onPullRequestFail: { goto: 'implement', maxRounds: 2 } },
    ]);

  it('sends a failing check and a failing pull request to the step they always went to: regression test', () => {
    const pint = plain();
    assert.equal(pint.routesTo('green', 'failed'), 'implement');
    assert.equal(pint.routesTo(OPEN, 'pull_request'), 'implement');
  });

  it('has no conflict route of its own: regression test', () => {
    const pint = plain();
    assert.equal(pint.routesTo('green', 'conflict'), undefined);
    assert.equal(pint.routesTo(OPEN, 'conflict'), undefined);
    assert.equal(pint.loopBack(batchOf(), 'green', 'conflict'), undefined);
  });
});
