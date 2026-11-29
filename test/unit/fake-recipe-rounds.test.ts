// The tests' fake recipe counts a route's rounds as the loaded recipe does, through the same
// `routeRounds` (Brewery #51 of #1259: the fake counted over the batch's whole life).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import type { Event, ScheduleRoute } from '../../src/schemas/events.ts';
import { attemptEvents as attempt } from '../helpers/attempt-events.ts';
import { fakeRecipe } from '../helpers/fake-recipes.ts';

const deadlineAt = '2026-10-22T13:00:00.000Z';
const pullRequest = 'https://github.com/acme/web/pull/12';
const head = 'd'.repeat(40);

const batchOf = (events: readonly Event[]) => {
  const found = fold([
    { type: 'batch.ordered', batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt },
    {
      type: 'batch.recipe_chosen',
      batchId: '12-1',
      recipe: 'fake',
      reason: 'label',
      source: 'label',
    },
    ...events,
  ]).batches.get('12-1');
  assert.ok(found !== undefined);
  return found;
};

describe("the fake recipe's rounds of a route (ADR 0461)", () => {
  const recipe = fakeRecipe({
    steps: ['implement', 'green', 'open'],
    checks: ['green'],
    actions: { open: 'openPullRequest' },
    routes: { green: { failed: 'implement' }, open: { pull_request: 'implement' } },
    maxRounds: 1,
  });
  const failed: ScheduleRoute = { from: 'green', why: 'failed' };
  const fix: ScheduleRoute = { from: 'open', why: 'pull_request', pullRequest, head };
  const firstPass = [
    ...attempt('implement', 1),
    ...attempt('green', 1),
    ...attempt('implement', 2, failed),
    ...attempt('green', 2),
  ];

  it("gives green its round again in a pass the pull request's fix began", () => {
    const batch = batchOf([...firstPass, ...attempt('implement', 3, fix), ...attempt('green', 3)]);
    assert.equal(recipe.rounds(batch, 'green', 'failed'), 0);
    assert.equal(recipe.loopBack(batch, 'green', 'failed'), 'implement');
  });

  it("counts green's round of its own pass: regression test", () => {
    const batch = batchOf(firstPass);
    assert.equal(recipe.rounds(batch, 'green', 'failed'), 1);
    assert.equal(recipe.loopBack(batch, 'green', 'failed'), undefined);
  });

  it("counts the pull request's fix rounds over the batch's life: regression test", () => {
    const batch = batchOf([...firstPass, ...attempt('implement', 3, fix), ...attempt('green', 3)]);
    assert.equal(recipe.rounds(batch, 'open', 'pull_request'), 1);
  });
});
