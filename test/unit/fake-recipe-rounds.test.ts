// The tests' fake recipe counts a route's rounds as the loaded recipe does, through the same
// `routeRounds`: a failed check's route per pass (ADR 0461), an open pull request's over the
// batch's life (ADR 0369).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ScheduleRoute } from '../../src/schemas/events.ts';
import { attemptEvents as attempt } from '../helpers/attempt-events.ts';
import { fakeRecipe } from '../helpers/fake-recipes.ts';
import { batchOf, rewoundTo } from '../helpers/rewind-events.ts';

const pullRequest = 'https://github.com/acme/web/pull/12';
const head = 'd'.repeat(40);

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
    const batch = batchOf([
      ...firstPass,
      ...attempt('implement', 3, fix),
      ...attempt('green', 3),
      rewoundTo('implement'),
      ...attempt('implement', 4, fix),
      ...attempt('green', 4),
    ]);
    assert.equal(recipe.rounds(batch, 'open', 'pull_request'), 2);
  });
});
