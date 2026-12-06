// The two reads that let a Cellarman's `done` with no commit succeed (ADR 1415, which amends ADR
// 0514): whether his round comes right after a Gauger round that committed, and whether it was sent
// back for the first failure of a check on its tree. Each guard of the two has a case that only it
// rejects. The limits are the plan's real ones on the default deep-brew recipe.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { failedCheckRouteOf, startsAfterCommittedRound } from '../../src/brewers/attempt-plan.ts';
import { fold } from '../../src/engine/fold.ts';
import type { StepBrewers } from '../../src/engine/recipe-files.ts';
import type { Event, ScheduleRoute } from '../../src/schemas/events.ts';
import {
  failedBrewerAttempt,
  failedCheckAttempt,
  refusedByGuardAttempt,
  retriedAttempt,
  roundRef,
  scheduledAttempt,
  startedAttempt,
  succeededAttempt,
} from '../helpers/commit-round-events.ts';
import { recipeBrewers, stepLimits } from '../helpers/step-limits.ts';

const TESTS = 'b'.repeat(40);
const FIRST = 'c'.repeat(40);
const SECOND = 'd'.repeat(40);
const GAUGER = 'e'.repeat(40);

const head: Event[] = [
  {
    type: 'batch.ordered',
    batchId: 'b1',
    order: { issue: 100 },
    routeBy: '2026-12-31T00:00:00.000Z',
  },
  {
    type: 'batch.recipe_chosen',
    batchId: 'b1',
    recipe: 'deep-brew',
    reason: 'a shared path',
    source: 'label',
  },
];

/** The Gauger's first round and the Cellarman's first, which committed FIRST. */
const first: Event[] = [
  scheduledAttempt('gauge', 1),
  startedAttempt('gauge', 1, 'a'.repeat(40)),
  succeededAttempt('gauge', 1, TESTS),
  scheduledAttempt('implement', 1),
  startedAttempt('implement', 1, TESTS),
  succeededAttempt('implement', 1, FIRST),
];

/** The Gauger's second round, which started at FIRST and ended as `ending` says. */
const gauged = (tip?: string): Event[] => [
  scheduledAttempt('gauge', 2, { from: 'mutants', why: 'findings' }),
  startedAttempt('gauge', 2, FIRST),
  succeededAttempt('gauge', 2, tip),
];

/** The Cellarman's second round, started at `at`. */
const second = (at: string, route?: ScheduleRoute): Event[] => [
  scheduledAttempt('implement', 2, route),
  startedAttempt('implement', 2, at),
];

const afterCommitted = (events: readonly Event[], attempt = 2, stepId = 'implement') =>
  stepLimits(events, stepId, attempt).afterCommittedRound === true;

describe('a Cellarman round right after a Gauger round that committed (#1415)', () => {
  const committed = [...head, ...first, ...gauged(GAUGER), ...second(GAUGER)];

  it('holds in the Cellarman’s limits for his second round, and in his retry of it', () => {
    assert.equal(afterCommitted(committed), true);
    const retried = [
      ...committed,
      failedBrewerAttempt('implement', 2),
      retriedAttempt('implement', 3),
      startedAttempt('implement', 3, GAUGER),
    ];
    assert.equal(afterCommitted(retried, 3), true);
  });

  it('does not hold for a later round of his on the commit the Gauger made', () => {
    const later = [
      ...committed,
      succeededAttempt('implement', 2, GAUGER),
      scheduledAttempt('implement', 3),
      startedAttempt('implement', 3, GAUGER),
    ];
    assert.equal(afterCommitted(later, 3), false);
  });

  it('does not hold when his only earlier round was refused by the tests guard, so none of his code is on the tree (#1469)', () => {
    const refused = [
      ...head,
      scheduledAttempt('gauge', 1),
      startedAttempt('gauge', 1, 'a'.repeat(40)),
      succeededAttempt('gauge', 1, TESTS),
      scheduledAttempt('implement', 1),
      startedAttempt('implement', 1, TESTS),
      refusedByGuardAttempt('implement', 1),
      scheduledAttempt('gauge', 2, { from: 'implement', why: 'failed' }),
      startedAttempt('gauge', 2, TESTS),
      succeededAttempt('gauge', 2, GAUGER),
      ...second(GAUGER),
    ];
    assert.equal(afterCommitted(refused), false);
  });

  it('regression test: holds when his latest round before the Gauger’s was refused by the tests guard but an earlier one succeeded', () => {
    const refusedLater = [
      ...head,
      ...first,
      scheduledAttempt('implement', 2),
      startedAttempt('implement', 2, FIRST),
      refusedByGuardAttempt('implement', 2),
      scheduledAttempt('gauge', 2, { from: 'implement', why: 'failed' }),
      startedAttempt('gauge', 2, FIRST),
      succeededAttempt('gauge', 2, GAUGER),
      scheduledAttempt('implement', 3),
      startedAttempt('implement', 3, GAUGER),
    ];
    assert.equal(afterCommitted(refusedLater, 3), true);
  });

  it('does not hold when the Gauger’s round ended on the commit it started at', () => {
    assert.equal(afterCommitted([...head, ...first, ...gauged(FIRST), ...second(FIRST)]), false);
  });

  it('does not hold when the Gauger’s round ended with no tip', () => {
    assert.equal(afterCommitted([...head, ...first, ...gauged(), ...second(FIRST)]), false);
  });

  it('does not hold when the Gauger’s latest round failed', () => {
    const failed = [
      ...head,
      ...first,
      scheduledAttempt('gauge', 2, { from: 'mutants', why: 'findings' }),
      startedAttempt('gauge', 2, FIRST),
      failedBrewerAttempt('gauge', 2),
      ...second(FIRST),
    ];
    assert.equal(afterCommitted(failed), false);
  });

  it('does not hold while the Gauger’s round has not finished', () => {
    const running = [
      ...head,
      ...first,
      scheduledAttempt('gauge', 2, { from: 'mutants', why: 'findings' }),
      startedAttempt('gauge', 2, FIRST),
      ...second(FIRST),
    ];
    assert.equal(afterCommitted(running), false);
  });

  it('does not hold when no Gauger round came before his', () => {
    const none = [
      ...head,
      scheduledAttempt('implement', 1),
      startedAttempt('implement', 1, TESTS),
      succeededAttempt('implement', 1, FIRST),
      ...second(FIRST),
    ];
    assert.equal(afterCommitted(none), false);
  });

  it('does not hold when a route brought the round back', () => {
    const routed = [
      ...head,
      ...first,
      ...gauged(GAUGER),
      ...second(GAUGER, { from: 'green', why: 'failed' }),
    ];
    assert.equal(afterCommitted(routed), false);
  });

  it('does not hold when his only earlier round belongs to the run before a recipe choice', () => {
    const again: Event[] = [
      ...head,
      ...first,
      {
        type: 'batch.recipe_chosen',
        batchId: 'b1',
        recipe: 'deep-brew',
        reason: 'a person chose it again',
        source: 'label',
      },
      ...gauged(GAUGER),
      ...second(GAUGER),
    ];
    assert.equal(afterCommitted(again), false);
  });

  it('is in the Cellarman’s limits and not in the Finer’s, which holds the tests guard too', () => {
    const fining = [
      ...head,
      ...first,
      scheduledAttempt('fine', 1),
      startedAttempt('fine', 1, FIRST),
      succeededAttempt('fine', 1, FIRST),
      ...gauged(GAUGER),
      scheduledAttempt('fine', 2),
      startedAttempt('fine', 2, GAUGER),
    ];
    assert.equal(afterCommitted(fining, 2, 'fine'), false);
    assert.equal(afterCommitted(committed), true);
  });

  it('does not hold for an attempt that is not on the path, or for a step the batch has not', () => {
    const batch = fold([...committed]).batches.get('b1');
    assert.ok(batch);
    const gauger = (stepId: string) => stepId === 'gauge';
    assert.equal(startsAfterCommittedRound(batch, roundRef('implement', 2), gauger), true);
    assert.equal(startsAfterCommittedRound(batch, roundRef('implement', 9), gauger), false);
    assert.equal(startsAfterCommittedRound(batch, roundRef('nobody', 1), gauger), false);
  });

  it('does not hold for a batch with no path, or when the Gauger’s step is not in the batch', () => {
    const batch = fold([...committed]).batches.get('b1');
    assert.ok(batch);
    const gauger = (stepId: string) => stepId === 'gauge';
    const { path: _path, ...unpathed } = batch;
    assert.equal(startsAfterCommittedRound(unpathed, roundRef('implement', 2), gauger), false);
    const steps = new Map([...batch.steps].filter(([stepId]) => stepId !== 'gauge'));
    assert.equal(
      startsAfterCommittedRound({ ...batch, steps }, roundRef('implement', 2), gauger),
      false,
    );
  });

  it('tells the Gauger’s steps by the attempt of the path, not by the step alone', () => {
    const batch = fold([...committed]).batches.get('b1');
    assert.ok(batch);
    const asked: string[] = [];
    const gauger = (stepId: string, attempt: number) => {
      asked.push(`${stepId}-${attempt}`);
      return stepId === 'gauge' && attempt === 2;
    };
    assert.equal(startsAfterCommittedRound(batch, roundRef('implement', 2), gauger), true);
    assert.ok(asked.includes('gauge-2'));
    assert.equal(
      startsAfterCommittedRound(batch, roundRef('implement', 2), (stepId, attempt) =>
        gauger(stepId, attempt + 1),
      ),
      false,
    );
  });
});

describe('a Cellarman round sent back for a failing check (#1415)', () => {
  const GREEN: ScheduleRoute = { from: 'green', why: 'failed' };

  /** His first round, the Finer and green, which `green` ended as given, then his second round. */
  const afterGreen = (green: Event[], at = FIRST): Event[] => [
    ...head,
    ...first,
    scheduledAttempt('green', 1),
    startedAttempt('green', 1, FIRST),
    ...green,
    scheduledAttempt('implement', 2, GREEN),
    startedAttempt('implement', 2, at),
  ];

  /** The finding about the change as a whole in the limits of his second round, when they have one. */
  const found = (events: readonly Event[]) => stepLimits(events, 'implement', 2).findingsRoute;

  const killed: Event = {
    type: 'step.finished',
    at: '2026-10-15T12:00:00.000Z',
    ...roundRef('green', 1),
    outcome: { kind: 'failed', retryable: true, reason: 'ran out of time' },
    readings: [
      {
        result: 'exited',
        check: 'test',
        command: 'npm test',
        durationMs: 1000,
        exitCode: 1,
        tail: '',
      },
    ],
  };

  it('gives one finding about the change as a whole for the first failure on its tree', () => {
    const limits = stepLimits(afterGreen([failedCheckAttempt('green', 1)]), 'implement', 2);
    assert.deepEqual(limits.findingsRoute, { from: 'green', findings: [{}] });
    assert.deepEqual(limits.answers, ['not-this-changes']);
  });

  it('gives none for a check that failed with no readings', () => {
    const bare: Event = {
      type: 'step.finished',
      at: '2026-10-15T12:00:00.000Z',
      ...roundRef('green', 1),
      outcome: { kind: 'failed', retryable: false, reason: 'tests fail' },
    };
    assert.equal(found(afterGreen([bare])), undefined);
  });

  it('gives none for a check the engine retries, such as one killed at its deadline', () => {
    assert.equal(found(afterGreen([killed])), undefined);
  });

  it('gives none for a check that succeeded', () => {
    assert.equal(found(afterGreen([succeededAttempt('green', 1, undefined, true)])), undefined);
  });

  it('gives none for a check that did not finish', () => {
    const running = [
      ...head,
      ...first,
      scheduledAttempt('green', 1),
      startedAttempt('green', 1, FIRST),
      ...second(FIRST, GREEN),
    ];
    assert.equal(found(running), undefined);
  });

  it('gives none for a round the tests guard refused, which goes to the Gauger', () => {
    const refused = [
      ...head,
      ...first,
      scheduledAttempt('implement', 2),
      startedAttempt('implement', 2, FIRST),
      refusedByGuardAttempt('implement', 2),
      scheduledAttempt('implement', 3, { from: 'implement', why: 'failed' }),
      startedAttempt('implement', 3, FIRST),
    ];
    assert.equal(stepLimits(refused, 'implement', 3).findingsRoute, undefined);
  });

  it('gives none when the same check failed before on the same tree', () => {
    const twice = [
      ...head,
      ...first,
      scheduledAttempt('green', 1),
      startedAttempt('green', 1, FIRST),
      failedCheckAttempt('green', 1),
      scheduledAttempt('green', 2),
      startedAttempt('green', 2, FIRST),
      failedCheckAttempt('green', 2),
      scheduledAttempt('implement', 2, GREEN),
      startedAttempt('implement', 2, FIRST),
    ];
    assert.equal(found(twice), undefined);
  });

  it('gives one when the check failed before on another tree', () => {
    const fixed = [
      ...head,
      ...first,
      scheduledAttempt('green', 1),
      startedAttempt('green', 1, FIRST),
      failedCheckAttempt('green', 1),
      scheduledAttempt('green', 2),
      startedAttempt('green', 2, SECOND),
      failedCheckAttempt('green', 2),
      scheduledAttempt('implement', 2, GREEN),
      startedAttempt('implement', 2, SECOND),
    ];
    assert.deepEqual(found(fixed), { from: 'green', findings: [{}] });
  });

  it('gives one when only a retryable failure of the check came before on the tree', () => {
    const slow = [
      ...head,
      ...first,
      scheduledAttempt('green', 1),
      startedAttempt('green', 1, FIRST),
      killed,
      retriedAttempt('green', 2),
      startedAttempt('green', 2, FIRST),
      failedCheckAttempt('green', 2),
      scheduledAttempt('implement', 2, GREEN),
      startedAttempt('implement', 2, FIRST),
    ];
    assert.deepEqual(found(slow), { from: 'green', findings: [{}] });
  });

  it('gives one for a check that ran in no recorded worktree', () => {
    const unplaced: Event = {
      type: 'step.started',
      at: '2026-10-15T12:00:00.000Z',
      ...roundRef('green', 1),
    };
    const events = [
      ...head,
      ...first,
      scheduledAttempt('green', 1),
      unplaced,
      failedCheckAttempt('green', 1),
      scheduledAttempt('implement', 2, GREEN),
      startedAttempt('implement', 2, FIRST),
    ];
    assert.deepEqual(found(events), { from: 'green', findings: [{}] });
  });

  it('gives none for a step the batch has not, and for a round with no route', () => {
    const batch = fold([...afterGreen([failedCheckAttempt('green', 1)])]).batches.get('b1');
    assert.ok(batch);
    assert.deepEqual(failedCheckRouteOf(batch, roundRef('implement', 2)), {
      from: 'green',
      findings: [{}],
    });
    assert.equal(failedCheckRouteOf(batch, roundRef('nobody', 1)), undefined);
    assert.equal(failedCheckRouteOf(batch, roundRef('implement', 1)), undefined);
  });

  it('gives none to a brewer that is not the Cellarman', () => {
    const fining = [
      ...head,
      ...first,
      scheduledAttempt('green', 1),
      startedAttempt('green', 1, FIRST),
      failedCheckAttempt('green', 1),
      scheduledAttempt('fine', 2, GREEN),
      startedAttempt('fine', 2, FIRST),
    ];
    assert.equal(stepLimits(fining, 'fine', 2).findingsRoute, undefined);
  });

  it('gives neither exemption to a brewer with the pull request’s out doc and no tests guard', () => {
    const unguarded: StepBrewers = {
      has: (recipe, stepId) => recipeBrewers.has(recipe, stepId),
      find: (recipe, stepId) => {
        const found = recipeBrewers.find(recipe, stepId);
        return found === undefined || stepId !== 'implement'
          ? found
          : {
              ...found,
              brewer: {
                ...found.brewer,
                guards: found.brewer.guards.filter((guard) => guard !== 'testsUnchanged'),
              },
            };
      },
    };
    const sentBack = afterGreen([failedCheckAttempt('green', 1)]);
    const committed = [...head, ...first, ...gauged(GAUGER), ...second(GAUGER)];
    // The same events give the guarded Cellarman each exemption.
    assert.ok(stepLimits(sentBack, 'implement', 2).findingsRoute);
    assert.equal(stepLimits(committed, 'implement', 2).afterCommittedRound, true);
    const failed = stepLimits(sentBack, 'implement', 2, unguarded);
    assert.equal(failed.findingsRoute, undefined);
    assert.equal(failed.answers, undefined);
    assert.equal(stepLimits(committed, 'implement', 2, unguarded).afterCommittedRound, undefined);
  });
});
