// What the Gauger's tests of green's rounds per pass leave to be shown: a route's
// count where its attempt has not started, a blocking Brett step's count, and the branch a routed
// attempt's kept merge names. The batches are folded from events, the recipes the loaded ones.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { mergeBranchOf, routeOf } from '../../src/brewers/attempt-routes.ts';
import { readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event, ScheduleRoute } from '../../src/schemas/events.ts';
import type { MergeResult } from '../../src/schemas/store.ts';
import { attemptEvents } from '../helpers/attempt-events.ts';
import { recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { brewerStep, checkStep } from '../helpers/recipe-steps.ts';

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
    building('tasted', [
      brewerStep('implement', 'cellarman'),
      brewerStep('taste', 'taster', {
        lens: 'diff/correctness',
        onFindings: { goto: 'implement', maxRounds: 1 },
      }),
      {
        id: 'open',
        action: 'openPullRequest',
        onPullRequestFail: { goto: 'implement', maxRounds: 1 },
      },
    ]),
    building('checked', [
      brewerStep('implement', 'cellarman'),
      checkStep('green', 'test', { onFail: { goto: 'implement', maxRounds: 1 } }),
      { id: 'open', action: 'openPullRequest' },
    ]),
    building('brewed', [
      brewerStep('gauge', 'gauger'),
      brewerStep('implement', 'cellarman'),
      checkStep('green', 'test', { onFail: { goto: 'implement', maxRounds: 1 } }),
      brewerStep('mutants', 'brett', {
        blocking: true,
        onBlocked: { findings: { goto: 'gauge', maxRounds: 2 } },
      }),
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
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe, reason: 'label', source: 'label' }),
];

const attempt = attemptEvents;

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

describe("a blocking Brett step's onBlocked route's rounds (#1223, ADR 2127)", () => {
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

  it("still counts an earlier pass's round once the pull request's fix brought the batch back: a blocking Brett step's route counts over the batch's life (ADR 2127)", () => {
    const batch = batchOf('brewed', [...firstPass, ...attempt('implement', 2, fix)]);
    assert.equal(brewed?.rounds(batch, 'mutants', 'findings'), 1);
  });
});

describe('a pass begun by an attempt that never started (#1223, ADR 0461)', () => {
  const brewed = recipes.find('brewed');
  const failed: ScheduleRoute = { from: 'green', why: 'failed' };
  const fix: ScheduleRoute = { from: 'open', why: 'pull_request', pullRequest, head };
  // The pull request's fix scheduled implement#2, which never started (a Stuck abandoned it);
  // implement#3 answered it.
  const events = [
    ...attempt('gauge', 1),
    ...attempt('implement', 1),
    ...attempt('green', 1),
    ...attempt('implement', 2, fix, false),
    ...attempt('implement', 3, fix),
    ...attempt('green', 2),
    ...attempt('implement', 4, failed),
  ];

  it('begins the pass at the attempt of the fix that started, never at the one that did not', () => {
    const batch = batchOf('brewed', events);
    assert.equal(brewed?.rounds(batch, 'green', 'failed'), 1);
    assert.equal(brewed?.loopBack(batch, 'green', 'failed'), undefined);
  });
});

describe("a Taster's onFindings route counts per run, never per pass (#1223, ADR 0461)", () => {
  const tasted = recipes.find('tasted');
  const findings: ScheduleRoute = { from: 'taste', why: 'findings' };
  const fix: ScheduleRoute = { from: 'open', why: 'pull_request', pullRequest, head };
  // The Taster's round is used before the pull request's fix brings the batch back through it.
  const events = [
    ...attempt('implement', 1),
    ...attempt('taste', 1),
    ...attempt('implement', 2, findings),
    ...attempt('taste', 2),
    ...attempt('implement', 3, fix),
    ...attempt('taste', 3),
  ];

  it("keeps the round the Taster's findings took before the pull request's fix", () => {
    const batch = batchOf('tasted', events);
    assert.equal(tasted?.rounds(batch, 'taste', 'findings'), 1);
    assert.equal(tasted?.loopBack(batch, 'taste', 'findings'), undefined);
  });
});

describe("the route input of a failed check's attempt, where its start merge kept nothing (#1223)", () => {
  const failed: ScheduleRoute = { from: 'green', why: 'failed' };
  const events: Event[] = [
    ...attempt('implement', 1),
    eventBuilders['step.scheduled']({
      batchId: '12-1',
      stepId: 'green',
      attempt: 1,
      deadlineAt,
    }),
    eventBuilders['step.started']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: '12-1',
      stepId: 'green',
      attempt: 1,
      worktree: {
        repo: 'acme/web',
        path: join('/work', 'green-1'),
        branch: 'foedrum/12-1/web',
        commit: 'c'.repeat(40),
      },
    }),
    eventBuilders['step.finished']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: '12-1',
      stepId: 'green',
      attempt: 1,
      outcome: { kind: 'failed', retryable: false, reason: 'npm test exited 1' },
    }),
    ...attempt('implement', 2, failed, false),
  ];
  const planned = (merge: MergeResult | undefined) =>
    routeOf(
      batchOf('checked', events),
      { batchId: '12-1', stepId: 'implement', attempt: 2 },
      () => undefined,
      () => merge,
    );

  it('does not tell the brewer to resolve a merge', () => {
    const text = planned(undefined)?.text ?? '';
    assert.match(text, /Step green ended: npm test exited 1/);
    assert.doesNotMatch(text, /Resolve each file|git add|never abort/);
  });

  it('tells it to, once the start merge kept a conflict', () => {
    const text = planned({ base: tip, kept: { files: [], more: 0 } })?.text ?? '';
    assert.match(text, /Resolve each file/);
  });
});

describe("the base branch a routed attempt's kept merge names (#1223, ADR 0461)", () => {
  const batch = batchOf('brewed', [
    eventBuilders['pull_request.base_checked']({
      batchId: '12-1',
      pullRequest,
      branch: 'release',
      tip,
      head,
      conflicts: ['src/a.ts'],
    }),
  ]);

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

describe('a routed attempt a Stuck abandoned before it started (#1223, ADR 0461)', () => {
  const brewed = recipes.find('brewed');
  const failed: ScheduleRoute = { from: 'green', why: 'failed' };
  const mutants: ScheduleRoute = { from: 'mutants', why: 'findings' };
  // Green #1 failed and scheduled implement#2, which a Stuck abandoned before it started; the
  // person's retry scheduled implement#3, which answered it. Mutants then sent the batch back to
  // the Gauger, a later pass through green.
  const events: Event[] = [
    ...attempt('gauge', 1),
    ...attempt('implement', 1),
    ...attempt('green', 1),
    ...attempt('implement', 2, failed, false),
    eventBuilders['batch.stuck']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: '12-1',
      reason: {
        kind: 'blocked',
        stepId: 'implement',
        blockerKind: 'environment',
        summary: 'the worktree could not be made',
      },
      options: ['retry', 'cancel'],
      remindAt: deadlineAt,
    }),
    eventBuilders['batch.resumed']({
      batchId: '12-1',
      by: 'ada',
      via: 'terminal',
      action: 'retry',
    }),
    ...attempt('implement', 3, failed),
    ...attempt('green', 2),
    ...attempt('mutants', 1),
    ...attempt('gauge', 2, mutants),
    ...attempt('implement', 4),
  ];

  it('counts it in no later pass, so the later pass keeps its round', () => {
    const batch = batchOf('brewed', events);
    assert.equal(brewed?.rounds(batch, 'green', 'failed'), 0);
    assert.equal(brewed?.loopBack(batch, 'green', 'failed'), 'implement');
  });
});

describe('a routed attempt a Stuck abandoned, by the route that scheduled it (#1223, ADR 0461)', () => {
  const stuck = eventBuilders['batch.stuck']({
    at: '2026-10-15T12:00:00.000Z',
    batchId: '12-1',
    reason: {
      kind: 'blocked',
      stepId: 'implement',
      blockerKind: 'environment',
      summary: 'the worktree could not be made',
    },
    options: ['retry', 'cancel'],
    remindAt: deadlineAt,
  });
  const retry = eventBuilders['batch.resumed']({
    batchId: '12-1',
    by: 'ada',
    via: 'terminal',
    action: 'retry',
  });
  /** Attempt `number` of implement, scheduled by `route` and abandoned by a Stuck, started or not. */
  const abandoned = (number: number, route: ScheduleRoute, started: boolean): Event[] => [
    ...attempt('implement', number, route, false),
    ...(started
      ? [
          eventBuilders['step.started']({
            batchId: '12-1',
            stepId: 'implement',
            attempt: number,
            at: '2026-10-15T12:00:00.000Z',
            worktree: {
              repo: 'acme/web',
              path: join('/work', `implement-${number}`),
              branch: 'foedrum/12-1/web',
              commit: 'c'.repeat(40),
            },
          }),
        ]
      : []),
    stuck,
    retry,
  ];

  it("counts one that started in its pass's rounds", () => {
    const failed: ScheduleRoute = { from: 'green', why: 'failed' };
    const batch = batchOf('checked', [
      ...attempt('implement', 1),
      ...attempt('green', 1),
      ...abandoned(2, failed, true),
      ...attempt('implement', 3, failed),
    ]);
    assert.equal(recipes.find('checked')?.rounds(batch, 'green', 'failed'), 2);
  });

  it("counts one that did not start in a Taster's per-run rounds", () => {
    const findings: ScheduleRoute = { from: 'taste', why: 'findings' };
    const batch = batchOf('tasted', [
      ...attempt('implement', 1),
      ...attempt('taste', 1),
      ...abandoned(2, findings, false),
      ...attempt('implement', 3, findings),
      ...attempt('taste', 2),
    ]);
    assert.equal(recipes.find('tasted')?.rounds(batch, 'taste', 'findings'), 2);
  });

  it("counts one that did not start in its pull request's rounds over the batch's life", () => {
    const fix: ScheduleRoute = { from: 'open', why: 'pull_request', pullRequest, head };
    const batch = batchOf('tasted', [
      ...attempt('implement', 1),
      ...attempt('taste', 1),
      ...abandoned(2, fix, false),
      ...attempt('implement', 3, fix),
    ]);
    assert.equal(recipes.find('tasted')?.rounds(batch, 'open', 'pull_request'), 2);
  });
});

// A person's retry or answer after a Stuck schedules the step's next attempt as decide does: with
// `retry: true` or `answered: true` and no route, which stands in for the routed attempt before it.
const stuckEvent = eventBuilders['batch.stuck']({
  at: '2026-10-15T12:00:00.000Z',
  batchId: '12-1',
  reason: {
    kind: 'blocked',
    stepId: 'implement',
    blockerKind: 'environment',
    summary: 'the worktree could not be made',
  },
  options: ['retry', 'cancel'],
  remindAt: deadlineAt,
});
const resumedEvent = eventBuilders['batch.resumed']({
  batchId: '12-1',
  by: 'ada',
  via: 'terminal',
  action: 'retry',
});
/** The attempt a person's follow-up scheduled: no route, started and finished. */
const followUp = (stepId: string, number: number, how: 'retry' | 'answered'): Event[] =>
  attempt(stepId, number).map((event) =>
    event.type === 'step.scheduled' ? { ...event, [how]: true } : event,
  );
/** The attempt `number` of `stepId` was scheduled under `route`, and a Stuck abandoned it unstarted. */
const abandonedUnstarted = (stepId: string, number: number, route: ScheduleRoute): Event[] => [
  ...attempt(stepId, number, route, false),
  stuckEvent,
  resumedEvent,
];
/** The same, after it started. */
const abandonedStarted = (stepId: string, number: number, route: ScheduleRoute): Event[] => [
  ...attempt(stepId, number, route, false),
  eventBuilders['step.started']({
    at: '2026-10-15T12:00:00.000Z',
    batchId: '12-1',
    stepId,
    attempt: number,
    worktree: {
      repo: 'acme/web',
      path: join('/work', `${stepId}-${number}`),
      branch: 'foedrum/12-1/web',
      commit: 'c'.repeat(40),
    },
  }),
  stuckEvent,
  resumedEvent,
];

for (const how of ['retry', 'answered'] as const) {
  describe(`a person's ${how} of a routed attempt a Stuck abandoned (#1261, ADR 0461)`, () => {
    const brewed = recipes.find('brewed');
    const checked = recipes.find('checked');
    const failed: ScheduleRoute = { from: 'green', why: 'failed' };
    const fix: ScheduleRoute = { from: 'open', why: 'pull_request', pullRequest, head };

    it(`begins a pass at the ${how} of a fix that never started, so green has its round again`, () => {
      // Green failed once and implement#2 took its round; the pull request's fix scheduled
      // implement#3, which a Stuck abandoned before it started; implement#4 is the follow-up.
      const batch = batchOf('brewed', [
        ...attempt('gauge', 1),
        ...attempt('implement', 1),
        ...attempt('green', 1),
        ...attempt('implement', 2, failed),
        ...attempt('green', 2),
        ...abandonedUnstarted('implement', 3, fix),
        ...followUp('implement', 4, how),
        ...attempt('green', 3),
      ]);
      assert.equal(brewed?.rounds(batch, 'green', 'failed'), 0);
      assert.equal(brewed?.loopBack(batch, 'green', 'failed'), 'implement');
    });

    it(`counts the ${how} of green's round that never started, once, in its pass`, () => {
      const batch = batchOf('checked', [
        ...attempt('implement', 1),
        ...attempt('green', 1),
        ...abandonedUnstarted('implement', 2, failed),
        ...followUp('implement', 3, how),
        ...attempt('green', 2),
      ]);
      assert.equal(checked?.rounds(batch, 'green', 'failed'), 1);
      assert.equal(checked?.loopBack(batch, 'green', 'failed'), undefined);
    });
  });
}

describe("a person's retry of a routed attempt that started, never counted twice (#1261, ADR 0461)", () => {
  const failed: ScheduleRoute = { from: 'green', why: 'failed' };
  const findings: ScheduleRoute = { from: 'taste', why: 'findings' };
  const fix: ScheduleRoute = { from: 'open', why: 'pull_request', pullRequest, head };

  it("counts it and the retry as one round of green's pass", () => {
    const batch = batchOf('checked', [
      ...attempt('implement', 1),
      ...attempt('green', 1),
      ...abandonedStarted('implement', 2, failed),
      ...followUp('implement', 3, 'retry'),
      ...attempt('green', 2),
    ]);
    assert.equal(recipes.find('checked')?.rounds(batch, 'green', 'failed'), 1);
  });

  it("counts the retry of a Taster's round that never started with it, once, per run", () => {
    const batch = batchOf('tasted', [
      ...attempt('implement', 1),
      ...attempt('taste', 1),
      ...abandonedUnstarted('implement', 2, findings),
      ...followUp('implement', 3, 'retry'),
      ...attempt('taste', 2),
    ]);
    assert.equal(recipes.find('tasted')?.rounds(batch, 'taste', 'findings'), 1);
    assert.equal(recipes.find('tasted')?.loopBack(batch, 'taste', 'findings'), undefined);
  });

  it("counts the retry of the pull request's fix that never started with it, once, over the life", () => {
    const batch = batchOf('tasted', [
      ...attempt('implement', 1),
      ...attempt('taste', 1),
      ...abandonedUnstarted('implement', 2, fix),
      ...followUp('implement', 3, 'retry'),
    ]);
    assert.equal(recipes.find('tasted')?.rounds(batch, 'open', 'pull_request'), 1);
  });
});
