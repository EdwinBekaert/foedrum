// What decide does with an attempt lost because its driver stopped (#1754): a
// loss counts against no retry, until a step has lost two in a row, so a run that keeps bringing
// its driver down ends Stuck. The step has one attempt only, so what a loss does not count leaves
// it another, and one it counts leaves it none.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { expiredLeaseReason, lostReason } from '../../src/engine/supervisor.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';

const now = new Date('2026-10-15T12:00:00.000Z');
const context: Context = {
  now,
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({ pint: fakeRecipe({ steps: ['plan'], maxAttempts: 1 }) }),
};

// A lease that ran out with its owner gone, as the supervisor words it, and the end it records.
const expired = expiredLeaseReason('cellar', new Date('2026-10-15T11:59:00.000Z'));
const stopped = lostReason(expired);

const finishedAtNoon = (attempt: number, reason: string) =>
  eventBuilders['step.finished']({
    at: '2026-10-15T12:00:00.000Z',
    batchId: 'b1',
    stepId: 'plan',
    attempt,
    outcome: { kind: 'failed', retryable: true, reason },
  });

/** Batch b1 whose plan lost its earlier attempts for `reasons`, and runs the next one. */
const afterLosses = (reasons: readonly string[]): Event[] => [
  eventBuilders['batch.ordered']({
    batchId: 'b1',
    order: { issue: 100 },
    routeBy: '2026-12-31T00:00:00.000Z',
  }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'pint', reason: 'feature label' }),
  ...reasons.flatMap((reason, i) => [
    eventBuilders['step.scheduled']({
      batchId: 'b1',
      stepId: 'plan',
      attempt: i + 1,
      deadlineAt: '2026-10-15T11:00:00.000Z',
    }),
    eventBuilders['step.started']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: 'b1',
      stepId: 'plan',
      attempt: i + 1,
    }),
    finishedAtNoon(i + 1, reason),
  ]),
  eventBuilders['step.scheduled']({
    batchId: 'b1',
    stepId: 'plan',
    attempt: reasons.length + 1,
    deadlineAt: '2026-10-15T11:00:00.000Z',
    ...(reasons.length > 0 ? { retry: true } : {}),
  }),
  eventBuilders['step.started']({
    at: '2026-10-15T12:00:00.000Z',
    batchId: 'b1',
    stepId: 'plan',
    attempt: reasons.length + 1,
  }),
];

/** What decide records when the supervisor loses the running attempt of plan for `reason`. */
const lose = (
  events: Event[],
  attempt: number,
  reason: string,
  within: Context = context,
): readonly Event[] => {
  const command: Command = { kind: 'lose', batchId: 'b1', stepId: 'plan', attempt, reason };
  const decision = decide(fold(events), command, within);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  return decision.kind === 'accepted' ? decision.events : [];
};

describe('a step that keeps losing its driver (#1754)', () => {
  it('ends the batch Stuck on the third loss to a stopped driver in a row', () => {
    const events = lose(afterLosses([stopped, stopped]), 3, expired);
    assert.deepStrictEqual(
      events.map(({ type }) => type),
      ['step.finished', 'batch.stuck'],
    );
    const [, stuck] = events;
    assert.ok(stuck?.type === 'batch.stuck');
    assert.equal(stuck.reason.kind, 'attempts_exhausted');
    assert.equal(stuck.reason.kind === 'attempts_exhausted' && stuck.reason.stepId, 'plan');
  });

  it('ends no run of losses at an attempt that could not reach GitHub (#2131)', () => {
    // Attempts 1 and 2 were lost, 3 never reached GitHub, and 4 runs: its loss is the third.
    const events = [
      ...afterLosses([stopped, stopped]),
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: 'b1',
        stepId: 'plan',
        attempt: 3,
        outcome: {
          kind: 'failed',
          retryable: true,
          reason: 'GitHub did not answer within 30000 ms',
          unreachable: true,
        },
      }),
      eventBuilders['step.scheduled']({
        batchId: 'b1',
        stepId: 'plan',
        attempt: 4,
        deadlineAt: '2026-10-15T11:00:00.000Z',
        retry: true,
      }),
      eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: 'b1',
        stepId: 'plan',
        attempt: 4,
      }),
    ];
    assert.deepStrictEqual(
      lose(events, 4, expired).map(({ type }) => type),
      ['step.finished', 'batch.stuck'],
    );
  });

  it('schedules the attempt again after the first loss to a stopped driver: regression test', () => {
    const events = lose(afterLosses([]), 1, expired);
    assert.deepStrictEqual(
      events.map(({ type }) => type),
      ['step.finished', 'step.scheduled'],
    );
    const [, next] = events;
    assert.ok(next?.type === 'step.scheduled');
    assert.equal(next.attempt, 2);
    assert.equal(next.retry, true);
  });

  it('schedules the attempt again after the second loss to a stopped driver in a row: regression test', () => {
    const events = lose(afterLosses([stopped]), 2, expired);
    assert.deepStrictEqual(
      events.map(({ type }) => type),
      ['step.finished', 'step.scheduled'],
    );
    const [, next] = events;
    assert.ok(next?.type === 'step.scheduled');
    assert.equal(next.attempt, 3);
    assert.equal(next.retry, true);
  });

  it('schedules the attempt again after the second loss to a stopped driver since a failure of another kind: regression test', () => {
    // Stops on attempts 1, 3 and 4 are three on the step but never three in a row: attempt 2 failed
    // for another reason between them, and that one failure leaves the step one attempt of two.
    const twoAttempts: Context = {
      ...context,
      recipes: fakeRecipes({ pint: fakeRecipe({ steps: ['plan'], maxAttempts: 2 }) }),
    };
    const events = lose(
      afterLosses([stopped, lostReason('the worktree of the attempt is gone'), stopped]),
      4,
      expired,
      twoAttempts,
    );
    assert.deepStrictEqual(
      events.map(({ type }) => type),
      ['step.finished', 'step.scheduled'],
    );
    const [, next] = events;
    assert.ok(next?.type === 'step.scheduled');
    assert.equal(next.attempt, 5);
  });

  it('ends the batch Stuck on a loss that is no driver stop, however few came before it: regression test', () => {
    const events = lose(afterLosses([]), 1, 'the worktree of the attempt is gone');
    assert.deepStrictEqual(
      events.map(({ type }) => type),
      ['step.finished', 'batch.stuck'],
    );
  });
});
