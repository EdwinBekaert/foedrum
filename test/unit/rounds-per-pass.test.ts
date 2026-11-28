// What the Gauger's tests of green's rounds per pass leave to be shown (#1223, ADR 0461): a route's
// count where its attempt has not started, an onBlocked route's pass, and the branch a routed
// attempt's kept merge names. The batches are folded from events, the recipes the loaded ones.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { mergeBranchOf } from '../../src/brewers/attempt-plan.ts';
import { readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event, ScheduleRoute } from '../../src/schemas/events.ts';
import { recipeText } from '../helpers/brewery-files.ts';

const deadlineAt = '2026-10-22T13:00:00.000Z';
const pullRequest = 'https://github.com/acme/web/pull/12';
const head = 'd'.repeat(40);
const tip = 'e'.repeat(40);

const building = (name: string, steps: readonly unknown[]) => ({
  path: `recipes/${name}.jsonc`,
  text: recipeText(name, steps, { testFirst: false }),
});
const loaded = loadRecipes({
  ...readBreweryFiles(join(import.meta.dirname, '..', '..', 'no-brewery')),
  recipes: [
    building('checked', [
      { id: 'implement', brewer: 'cellarman' },
      { id: 'green', check: 'test', onFail: { goto: 'implement', maxRounds: 1 } },
      { id: 'open', action: 'openPullRequest' },
    ]),
    building('brewed', [
      { id: 'gauge', brewer: 'gauger' },
      { id: 'implement', brewer: 'cellarman' },
      { id: 'green', check: 'test', onFail: { goto: 'implement', maxRounds: 1 } },
      {
        id: 'mutants',
        brewer: 'brett',
        blocking: true,
        onBlocked: { findings: { goto: 'gauge', maxRounds: 2 } },
      },
      {
        id: 'open',
        action: 'openPullRequest',
        onPullRequestFail: { goto: 'implement', maxRounds: 1 },
      },
    ]),
  ],
});
if (!loaded.valid) throw new Error(loaded.problems.join('\n'));
const { recipes } = loaded;

const ordered = (recipe: string): Event[] => [
  { type: 'batch.ordered', batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt },
  { type: 'batch.recipe_chosen', batchId: '12-1', recipe, reason: 'label', source: 'label' },
];

/** The attempt of `stepId` scheduled, and started and finished unless `finished` is false. */
const attempt = (
  stepId: string,
  number: number,
  route?: ScheduleRoute,
  finished = true,
): Event[] => {
  const ref = { batchId: '12-1', stepId, attempt: number };
  const worktree = {
    repo: 'acme/web',
    path: join('/work', `${stepId}-${number}`),
    branch: 'foedrum/12-1/web',
    commit: 'c'.repeat(40),
  };
  const scheduled: Event = {
    type: 'step.scheduled',
    ...ref,
    deadlineAt,
    ...(route === undefined ? {} : { route }),
  };
  if (!finished) return [scheduled];
  return [
    scheduled,
    { type: 'step.started', ...ref, worktree },
    { type: 'step.finished', ...ref, outcome: { kind: 'succeeded', output: null } },
  ];
};

const batchOf = (recipe: string, events: readonly Event[]) => {
  const found = fold([...ordered(recipe), ...events]).batches.get('12-1');
  assert.ok(found !== undefined);
  return found;
};

describe("a route's rounds where its attempts started or not (#1223, ADR 0461)", () => {
  const checked = recipes.find('checked');
  const failed: ScheduleRoute = { from: 'green', why: 'failed' };

  it('counts no round of a batch none of whose attempts started', () => {
    const batch = batchOf('checked', attempt('implement', 1, undefined, false));
    assert.equal(batch.path, undefined);
    assert.equal(checked?.rounds(batch, 'green', 'failed'), 0);
  });

  it("counts the round of a route's attempt that is scheduled and not yet started", () => {
    const batch = batchOf('checked', [
      ...attempt('implement', 1),
      ...attempt('green', 1),
      ...attempt('implement', 2, failed, false),
    ]);
    assert.equal(checked?.rounds(batch, 'green', 'failed'), 1);
  });
});

describe("an onBlocked route's rounds per pass (#1223, ADR 0461)", () => {
  const brewed = recipes.find('brewed');
  const mutants: ScheduleRoute = { from: 'mutants', why: 'findings' };
  const fix: ScheduleRoute = { from: 'open', why: 'pull_request', pullRequest, head };
  const firstPass = [
    ...attempt('gauge', 1),
    ...attempt('implement', 1),
    ...attempt('green', 1),
    ...attempt('mutants', 1),
    ...attempt('gauge', 2, mutants),
  ];

  it("counts the rounds its findings took in the pass, back to the Gauger's step", () => {
    assert.equal(brewed?.rounds(batchOf('brewed', firstPass), 'mutants', 'findings'), 1);
  });

  it("counts none of an earlier pass's once the pull request's fix brought the batch back", () => {
    const batch = batchOf('brewed', [...firstPass, ...attempt('implement', 2, fix)]);
    assert.equal(brewed?.rounds(batch, 'mutants', 'findings'), 0);
  });
});

describe("the base branch a routed attempt's kept merge names (#1223, ADR 0461)", () => {
  const checked = (branch: string): Event => ({
    type: 'pull_request.base_checked',
    batchId: '12-1',
    pullRequest,
    branch,
    tip,
    head,
    conflicts: ['src/a.ts'],
  });
  const batch = batchOf('brewed', [checked('release')]);

  it("is its pull request's base for a pull request's route", () => {
    const fix: ScheduleRoute = { from: 'open', why: 'pull_request', pullRequest, head };
    assert.equal(mergeBranchOf(batch, fix), 'release');
  });

  it("is the base, unnamed, for a check step's conflict", () => {
    const route: ScheduleRoute = {
      from: 'green',
      why: 'failed',
      cause: { kind: 'conflict', tip },
    };
    assert.equal(mergeBranchOf(batch, route), 'its base');
  });
});
