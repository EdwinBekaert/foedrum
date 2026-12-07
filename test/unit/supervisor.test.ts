import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type AttemptRef, attemptKey } from '../../src/engine/attempt-key.ts';
import { type CheckSlots, checkSlots } from '../../src/engine/check-slots.ts';
import type { DueBatch, Lease } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Stall } from '../../src/engine/recipes.ts';
import {
  type AttemptProgress,
  planTick,
  type TickInput,
  watchFlush,
} from '../../src/engine/supervisor.ts';
import type { Event } from '../../src/schemas/events.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { checkRecipes, stepBatch } from '../helpers/check-batches.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import {
  baseChecked,
  baseTip,
  checksFinished,
  checksPending,
  failedCheck,
  firstHead,
  fixPullRequest,
  fixRound,
  OPEN,
  openedOnTap,
  passedCheck,
  pushed,
  secondHead,
} from '../helpers/open-pull-request.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { windDownEnded, windDownStarted } from '../helpers/wind-down.ts';

const minute = 60_000;
const now = new Date('2026-10-15T12:00:00.000Z');
const past = '2026-10-15T11:00:00.000Z';
const ahead = '2026-10-15T13:00:00.000Z';
// A hung process: no line from claude's stream for this long.
const stall: Stall = { minutes: 20 };

const startedAt = '2026-10-15T12:00:00.000Z';

/** The fields of the order of `batchId`, to be routed by `routeBy`. */
const orderOf = (batchId: string, routeBy = ahead) => ({
  batchId,
  order: { issue: Number(batchId.slice(1)) },
  routeBy,
});
const plan = (batchId: string, attempt = 1): AttemptRef => ({ batchId, stepId: 'plan', attempt });
/** `batchId` brewing `recipe`, with plan#1 started and due at `deadlineAt`. */
const brewing = (batchId: string, deadlineAt = ahead, recipe = 'pint'): Event[] => [
  eventBuilders['batch.ordered'](orderOf(batchId)),
  recipeChosenBy.label({ batchId, recipe, reason: 'feature label' }),
  eventBuilders['step.scheduled']({ ...plan(batchId), deadlineAt }),
  eventBuilders['step.started']({ ...plan(batchId), at: startedAt }),
];
const conditioning = (batchId: string, remindAt = past): Event[] => [
  eventBuilders['batch.ordered'](orderOf(batchId)),
  eventBuilders['batch.waiting']({
    batchId,
    on: { kind: 'merge', pullRequest: 'https://github.com/acme/api/pull/7' },
    remindAt,
  }),
];
const stuck = (batchId: string, remindAt = past): Event[] => [
  ...brewing(batchId, past),
  eventBuilders['batch.stuck']({
    at: '2026-10-15T12:00:00.000Z',
    batchId,
    reason: { kind: 'deadline_passed', stepId: 'plan', deadlineAt: past },
    options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
    remindAt,
  }),
];
const leaseOf = (ref: AttemptRef | string, expiresAt = '2026-10-15T11:59:00.000Z'): Lease => ({
  attemptKey: typeof ref === 'string' ? ref : attemptKey.encode(ref),
  owner: 'runner-1',
  expiresAt: new Date(expiresAt),
});
const dueAt = (batchId: string, deadlineAt = past): DueBatch => ({
  batchId,
  deadlineAt: new Date(deadlineAt),
});

const input = (
  events: Event[],
  extra: Partial<Omit<TickInput, 'state' | 'progress'>> & {
    progress?: Record<string, AttemptProgress>;
  } = {},
): TickInput => {
  const { progress = {}, ...rest } = extra;
  return {
    state: fold(events),
    due: [],
    expiredLeases: [],
    progress: { progress: (ref) => progress[attemptKey.encode(ref)] },
    recipes: fakeRecipes({
      pint: fakeRecipe({ steps: ['plan', 'implement'], stall }),
      calm: fakeRecipe({ steps: ['plan', 'implement'] }),
    }),
    now,
    ...rest,
  };
};
const idle = (minutesAgo: number, turns = 0): AttemptProgress => ({
  lastProgressAt: new Date(now.getTime() - minutesAgo * minute),
  turnsWithoutProgress: turns,
});
const expire = (batchId: string) =>
  ({ kind: 'expire', batchId, stepId: 'plan', attempt: 1 }) as const;
const lose = (batchId: string) =>
  ({
    kind: 'lose',
    batchId,
    stepId: 'plan',
    attempt: 1,
    reason: 'the lease of runner-1 expired at 2026-10-15T11:59:00.000Z',
  }) as const;

describe('planTick: a cap on check steps (ADR 0526)', () => {
  const green = (batchId: string) =>
    ({ kind: 'expire', batchId, stepId: 'green', attempt: 1 }) as const;
  const tick = (events: Event[], slots: CheckSlots | undefined) =>
    planTick(
      input(events, {
        due: [dueAt('b2')],
        recipes: checkRecipes,
        ...(slots === undefined ? {} : { checkSlots: slots }),
      }),
    );
  // b1's check runs, and b2's waits past the deadline it was scheduled with.
  const waiting = (): Event[] => [
    ...stepBatch('b1', { deadlineAt: ahead, startedAt: past }),
    ...stepBatch('b2', { deadlineAt: past }),
  ];

  it('expires no check that has not started, whose deadline counts from its start', () => {
    assert.deepStrictEqual(tick(waiting(), checkSlots(checkRecipes, 1)).commands, []);
  });

  it('expires a check of a batch no driver holds, though it would wait for a slot', () => {
    const plan = planTick(
      input(waiting(), {
        due: [dueAt('b2')],
        recipes: checkRecipes,
        checkSlots: checkSlots(checkRecipes, 1) ?? assert.fail('a cap of 1'),
        starts: ({ batchId }) => batchId !== 'b2',
      }),
    );
    assert.deepStrictEqual(plan.commands, [green('b2')]);
  });

  it('still expires a brewer step that has not started past its deadline', () => {
    const events = stepBatch('b2', { recipe: 'planned', deadlineAt: past });
    const plan2 = { kind: 'expire', batchId: 'b2', stepId: 'plan', attempt: 1 } as const;
    assert.deepStrictEqual(tick(events, checkSlots(checkRecipes, 1)).commands, [plan2]);
  });

  it('still expires a started check past its deadline', () => {
    const events = stepBatch('b2', { deadlineAt: past, startedAt: past });
    assert.deepStrictEqual(tick(events, checkSlots(checkRecipes, 1)).commands, [green('b2')]);
  });

  it('expires a check that has not started past its deadline when no cap is set: regression test', () => {
    assert.deepStrictEqual(tick(waiting(), undefined).commands, [green('b2')]);
  });
});

describe('planTick: deadlines (invariant I5)', () => {
  it('expires the running attempt of a brewing batch that is past its deadline', () => {
    const tick = planTick(input(brewing('b1', past), { due: [dueAt('b1')] }));
    assert.deepStrictEqual(tick, { commands: [expire('b1')], releaseLeases: [] });
  });

  it('expires an attempt whose deadline is now, as the store counts it due', () => {
    const atNow = now.toISOString();
    const tick = planTick(input(brewing('b1', atNow), { due: [dueAt('b1', atNow)] }));
    assert.deepStrictEqual(tick.commands, [expire('b1')]);
  });

  it('expires a scheduled attempt that never started', () => {
    const events = [
      eventBuilders['batch.ordered'](orderOf('b1')),
      recipeChosenBy.label({ batchId: 'b1', recipe: 'pint', reason: 'feature label' }),
      eventBuilders['step.scheduled']({ ...plan('b1'), deadlineAt: past }),
    ];
    const tick = planTick(input(events, { due: [dueAt('b1')] }));
    assert.deepStrictEqual(tick.commands, [expire('b1')]);
  });

  it('expires the running step, not an earlier step that finished, and loses nothing for it', () => {
    const events: Event[] = [
      eventBuilders['batch.ordered'](orderOf('b1')),
      recipeChosenBy.label({ batchId: 'b1', recipe: 'pint', reason: 'feature label' }),
      eventBuilders['step.scheduled']({ ...plan('b1'), deadlineAt: '2026-10-15T10:00:00.000Z' }),
      eventBuilders['step.started']({ ...plan('b1'), at: startedAt }),
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: 'b1',
        stepId: 'plan',
        attempt: 1,
        outcome: { kind: 'succeeded', output: null },
      }),
      eventBuilders['step.scheduled']({
        batchId: 'b1',
        stepId: 'implement',
        attempt: 1,
        deadlineAt: past,
      }),
      eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: 'b1',
        stepId: 'implement',
        attempt: 1,
      }),
    ];
    const lease = leaseOf(plan('b1'));
    const tick = planTick(input(events, { due: [dueAt('b1')], expiredLeases: [lease] }));
    assert.deepStrictEqual(tick, {
      commands: [{ kind: 'expire', batchId: 'b1', stepId: 'implement', attempt: 1 }],
      releaseLeases: [lease.attemptKey],
    });
  });

  it('expires the attempt that was due first when two attempts of a batch are late', () => {
    const events: Event[] = [
      ...brewing('b1', '2026-10-15T10:30:00.000Z'),
      eventBuilders['step.scheduled']({
        batchId: 'b1',
        stepId: 'implement',
        attempt: 1,
        deadlineAt: past,
      }),
      eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: 'b1',
        stepId: 'implement',
        attempt: 1,
      }),
    ];
    const tick = planTick(input(events, { due: [dueAt('b1', '2026-10-15T10:30:00.000Z')] }));
    assert.deepStrictEqual(tick.commands, [expire('b1')]);
  });

  it('follows the folded state when the index names a batch whose attempt is not due', () => {
    const tick = planTick(input(brewing('b1', ahead), { due: [dueAt('b1')] }));
    assert.deepStrictEqual(tick.commands, []);
  });

  it('ignores a due batch the state does not know', () => {
    assert.deepStrictEqual(planTick(input([], { due: [dueAt('b9')] })).commands, []);
  });

  it('issues one command per batch, in the order the store lists them', () => {
    const events = [...brewing('b2', past), ...brewing('b1', past), ...conditioning('b3')];
    const due = [dueAt('b2'), dueAt('b3'), dueAt('b1')];
    const tick = planTick(input(events, { due }));
    assert.deepStrictEqual(tick.commands, [
      expire('b2'),
      { kind: 'remind', batchId: 'b3' },
      expire('b1'),
    ]);
  });
});

describe('planTick: reminders (ADR 0025)', () => {
  it('reminds a Conditioning batch whose reminder is due', () => {
    const tick = planTick(input(conditioning('b1'), { due: [dueAt('b1')] }));
    assert.deepStrictEqual(tick.commands, [{ kind: 'remind', batchId: 'b1' }]);
  });

  it('reminds a Stuck batch whose reminder is due', () => {
    const tick = planTick(input(stuck('b1'), { due: [dueAt('b1')] }));
    assert.deepStrictEqual(tick.commands, [{ kind: 'remind', batchId: 'b1' }]);
  });

  it('leaves a reminder that is not due yet', () => {
    const tick = planTick(input(stuck('b1', ahead), { due: [dueAt('b1')] }));
    assert.deepStrictEqual(tick.commands, []);
  });

  it('leaves a batch on tap or cancelled', () => {
    const cancelled: Event[] = [
      ...brewing('b1', past),
      eventBuilders['batch.cancelled']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: 'b1',
        by: 'octocat',
        via: 'plugin',
      }),
    ];
    assert.deepStrictEqual(planTick(input(cancelled, { due: [dueAt('b1')] })).commands, []);
  });
});

describe('planTick: routing deadlines (ADR 0032)', () => {
  it('reports an Ordered batch past its routing deadline as unrouted', () => {
    const tick = planTick(
      input([eventBuilders['batch.ordered'](orderOf('b1', past))], { due: [dueAt('b1')] }),
    );
    assert.deepStrictEqual(tick.commands, [{ kind: 'unrouted', batchId: 'b1' }]);
  });

  it('leaves an Ordered batch whose routing deadline is not due yet', () => {
    const tick = planTick(
      input([eventBuilders['batch.ordered'](orderOf('b1', ahead))], { due: [dueAt('b1')] }),
    );
    assert.deepStrictEqual(tick.commands, []);
  });

  it('leaves an Ordered batch past its routing deadline while the Brewery winds down: nothing routes it (#1239)', () => {
    const events = [eventBuilders['batch.ordered'](orderOf('b1', past)), windDownStarted()];
    const tick = planTick(input(events, { due: [dueAt('b1')] }));
    assert.deepStrictEqual(tick.commands, []);
  });

  it('reports it as unrouted once the wind-down ended (#1239)', () => {
    const events = [
      eventBuilders['batch.ordered'](orderOf('b1', past)),
      windDownStarted(),
      windDownEnded(),
    ];
    const tick = planTick(input(events, { due: [dueAt('b1')] }));
    assert.deepStrictEqual(tick.commands, [{ kind: 'unrouted', batchId: 'b1' }]);
  });
});

describe('planTick: expired leases (ADR 0027)', () => {
  it('loses the started attempt whose lease expired, and releases the lease', () => {
    const lease = leaseOf(plan('b1'));
    const tick = planTick(input(brewing('b1'), { expiredLeases: [lease] }));
    assert.deepStrictEqual(tick, { commands: [lose('b1')], releaseLeases: [lease.attemptKey] });
  });

  it('keeps the lease of a second lost attempt of a batch for the next tick, which loses it (ADR 0168)', () => {
    // Two children of a parallel group, both started, both of a run that was killed.
    const child = (stepId: string): Event[] => [
      eventBuilders['step.scheduled']({ batchId: 'b1', stepId, attempt: 1, deadlineAt: ahead }),
      eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: 'b1',
        stepId,
        attempt: 1,
      }),
    ];
    const events = [
      eventBuilders['batch.ordered'](orderOf('b1')),
      recipeChosenBy.label({ batchId: 'b1', recipe: 'flight', reason: 'feature label' }),
      ...child('security'),
      ...child('style'),
    ];
    const security = leaseOf({ batchId: 'b1', stepId: 'security', attempt: 1 });
    const style = leaseOf({ batchId: 'b1', stepId: 'style', attempt: 1 });
    const recipes = fakeRecipes({
      flight: fakeRecipe({ steps: ['tasting'], groups: { tasting: ['security', 'style'] } }),
    });
    const tick = planTick({ ...input(events, { expiredLeases: [security, style] }), recipes });
    assert.deepStrictEqual(tick, {
      commands: [{ ...lose('b1'), stepId: 'security' }],
      releaseLeases: [security.attemptKey],
    });
  });

  it('only releases the lease of an attempt that has not started: its deadline covers it', () => {
    const lease = leaseOf(plan('b1'));
    const events = [
      eventBuilders['batch.ordered'](orderOf('b1')),
      recipeChosenBy.label({ batchId: 'b1', recipe: 'pint', reason: 'feature label' }),
      eventBuilders['step.scheduled']({ ...plan('b1'), deadlineAt: ahead }),
    ];
    const tick = planTick(input(events, { expiredLeases: [lease] }));
    assert.deepStrictEqual(tick, { commands: [], releaseLeases: [lease.attemptKey] });
  });

  it('only releases the lease of an attempt a later attempt replaced', () => {
    const lease = leaseOf(plan('b1'));
    const events: Event[] = [
      ...brewing('b1'),
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: 'b1',
        stepId: 'plan',
        attempt: 1,
        outcome: { kind: 'cancelled' },
      }),
      eventBuilders['step.scheduled']({ ...plan('b1', 2), deadlineAt: ahead }),
      eventBuilders['step.started']({ ...plan('b1', 2), at: startedAt }),
    ];
    const tick = planTick(input(events, { expiredLeases: [lease] }));
    assert.deepStrictEqual(tick, { commands: [], releaseLeases: [lease.attemptKey] });
  });

  it('only releases the lease of an attempt abandoned when its batch got Stuck', () => {
    const lease = leaseOf(plan('b1'));
    const tick = planTick(input(stuck('b1', ahead), { expiredLeases: [lease] }));
    assert.deepStrictEqual(tick, { commands: [], releaseLeases: [lease.attemptKey] });
  });

  for (const key of ['b1/plan#1', attemptKey.encode(plan('b9'))]) {
    it(`only releases a lease of an attempt the state does not know: ${key}`, () => {
      const tick = planTick(input(brewing('b1'), { expiredLeases: [leaseOf(key)] }));
      assert.deepStrictEqual(tick, { commands: [], releaseLeases: [key] });
    });
  }

  it('expires rather than loses an attempt that is also past its deadline (invariant I5)', () => {
    const lease = leaseOf(plan('b1'));
    const tick = planTick(
      input(brewing('b1', past), { due: [dueAt('b1')], expiredLeases: [lease] }),
    );
    assert.deepStrictEqual(tick, { commands: [expire('b1')], releaseLeases: [lease.attemptKey] });
  });
});

describe('planTick: a stop longer than a deadline (ADR 1613, amending ADR 0529)', () => {
  const lease = leaseOf(plan('b1'));
  const atStart = (...leases: Lease[]) => {
    const keys = new Set(leases.map(({ attemptKey: key }) => key));
    return (expired: Lease): boolean => keys.has(expired.attemptKey);
  };

  it('loses rather than expires a started attempt past its deadline whose lease this start expired', () => {
    const tick = planTick(
      input(brewing('b1', past), {
        due: [dueAt('b1')],
        expiredLeases: [lease],
        expiredAtStart: atStart(lease),
      }),
    );
    assert.deepStrictEqual(tick, { commands: [lose('b1')], releaseLeases: [lease.attemptKey] });
  });

  it('expires an attempt past its deadline whose lease ran out but not at this start: regression test', () => {
    const tick = planTick(
      input(brewing('b1', past), {
        due: [dueAt('b1')],
        expiredLeases: [lease],
        expiredAtStart: atStart(),
      }),
    );
    assert.deepStrictEqual(tick, { commands: [expire('b1')], releaseLeases: [lease.attemptKey] });
  });

  it('expires an attempt past its deadline whose lease did not expire, though the start expired another: regression test', () => {
    const other = leaseOf(plan('b9'));
    const tick = planTick(
      input(brewing('b1', past), {
        due: [dueAt('b1')],
        expiredLeases: [other],
        expiredAtStart: atStart(other),
      }),
    );
    assert.deepStrictEqual(tick.commands, [expire('b1')]);
  });

  it('loses the attempt this start expired and expires the other batch whose lease ran out earlier, in one tick', () => {
    const earlier = leaseOf(plan('b2'));
    const events = [...brewing('b1', past), ...brewing('b2', past)];
    const tick = planTick(
      input(events, {
        due: [dueAt('b1'), dueAt('b2')],
        expiredLeases: [lease, earlier],
        expiredAtStart: atStart(lease),
      }),
    );
    assert.deepStrictEqual(
      [...tick.commands].sort((a, b) => a.batchId.localeCompare(b.batchId)),
      [lose('b1'), expire('b2')],
    );
  });

  it('loses a started attempt this start expired that is not yet past its deadline, as before: regression test', () => {
    const tick = planTick(
      input(brewing('b1', ahead), { expiredLeases: [lease], expiredAtStart: atStart(lease) }),
    );
    assert.deepStrictEqual(tick, { commands: [lose('b1')], releaseLeases: [lease.attemptKey] });
  });

  it('only releases the lease this start expired of an attempt that finished, though its deadline passed: regression test', () => {
    const events: Event[] = [
      ...brewing('b1', past),
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: 'b1',
        stepId: 'plan',
        attempt: 1,
        outcome: { kind: 'succeeded', output: null },
      }),
    ];
    const tick = planTick(
      input(events, { expiredLeases: [lease], expiredAtStart: atStart(lease) }),
    );
    assert.deepStrictEqual(tick, { commands: [], releaseLeases: [lease.attemptKey] });
  });

  // Two children of a parallel group, both started: a lost one left to the next tick would sit
  // past its deadline until then.
  const tasting = (deadlineAt: string): Event[] => {
    const child = (stepId: string): Event[] => [
      eventBuilders['step.scheduled']({ batchId: 'b1', stepId, attempt: 1, deadlineAt }),
      eventBuilders['step.started']({ batchId: 'b1', stepId, attempt: 1, at: startedAt }),
    ];
    return [
      eventBuilders['batch.ordered'](orderOf('b1')),
      recipeChosenBy.label({ batchId: 'b1', recipe: 'flight', reason: 'feature label' }),
      ...child('security'),
      ...child('style'),
    ];
  };
  const flight = fakeRecipes({
    flight: fakeRecipe({ steps: ['tasting'], groups: { tasting: ['security', 'style'] } }),
  });
  const childLease = (stepId: string, expiresAt?: string): Lease =>
    leaseOf({ batchId: 'b1', stepId, attempt: 1 }, expiresAt);
  const childLost = (stepId: string, expiresAt = '2026-10-15T11:59:00.000Z') =>
    ({
      kind: 'lose',
      batchId: 'b1',
      stepId,
      attempt: 1,
      reason: `the lease of runner-1 expired at ${expiresAt}`,
    }) as const;

  it('loses both parallel children of a batch whose leases this start expired, past their deadline, in one tick', () => {
    const security = childLease('security');
    const style = childLease('style');
    const tick = planTick({
      ...input(tasting(past), {
        due: [dueAt('b1')],
        expiredLeases: [security, style],
        expiredAtStart: atStart(security, style),
      }),
      recipes: flight,
    });
    assert.deepStrictEqual(tick, {
      commands: [childLost('security'), childLost('style')],
      releaseLeases: [security.attemptKey, style.attemptKey],
    });
  });

  it('loses the child this start expired in the tick that loses a sibling whose lease ran out earlier', () => {
    const earlierAt = '2026-10-15T11:30:00.000Z';
    const security = childLease('security', earlierAt);
    const style = childLease('style');
    const tick = planTick({
      ...input(tasting(ahead), {
        expiredLeases: [security, style],
        expiredAtStart: atStart(style),
      }),
      recipes: flight,
    });
    assert.deepStrictEqual(tick, {
      commands: [childLost('security', earlierAt), childLost('style')],
      releaseLeases: [security.attemptKey, style.attemptKey],
    });
  });

  it('keeps for the next tick the lease of a lost child this start did not expire, behind one it did: regression test', () => {
    const style = childLease('style');
    const security = childLease('security', '2026-10-15T11:30:00.000Z');
    const tick = planTick({
      ...input(tasting(ahead), {
        expiredLeases: [style, security],
        expiredAtStart: atStart(style),
      }),
      recipes: flight,
    });
    assert.deepStrictEqual(tick, {
      commands: [childLost('style')],
      releaseLeases: [style.attemptKey],
    });
  });
});

describe('planTick: stalls (ADR 0027)', () => {
  const stalled = (lastProgressAt: Date, turnsWithoutProgress: number) =>
    ({
      kind: 'stall',
      batchId: 'b1',
      stepId: 'plan',
      attempt: 1,
      lastProgressAt,
      turnsWithoutProgress,
    }) as const;
  const progressOf = (progress: AttemptProgress) => ({
    progress: { [attemptKey.encode(plan('b1'))]: progress },
  });

  it('stalls an attempt that said no line for the recipe minutes', () => {
    const progress = idle(20, 3);
    const tick = planTick(input(brewing('b1'), progressOf(progress)));
    assert.deepStrictEqual(tick.commands, [stalled(progress.lastProgressAt, 3)]);
  });

  it('leaves an attempt under the recipe minutes', () => {
    const tick = planTick(input(brewing('b1'), progressOf(idle(19, 3))));
    assert.deepStrictEqual(tick.commands, []);
  });

  // A brewer that reads or thinks for many turns is never stalled: a recipe that still carries a
  // turn limit (cast: its type has none) is read by its minutes alone.
  it('leaves an attempt with many turns without progress while its last line is recent', () => {
    const withTurns = { turns: 60, minutes: 20 } as Stall;
    const tick = planTick({
      ...input(brewing('b1'), progressOf(idle(1, 600))),
      recipes: fakeRecipes({ pint: fakeRecipe({ steps: ['plan'], stall: withTurns }) }),
    });
    assert.deepStrictEqual(tick.commands, []);
  });

  it('leaves an attempt whose recipe has no stall limit', () => {
    const tick = planTick(input(brewing('b1', ahead, 'calm'), progressOf(idle(600, 600))));
    assert.deepStrictEqual(tick.commands, []);
  });

  it('stalls on the recipe minutes whatever its turns without progress', () => {
    const progress = idle(20, 0);
    const tick = planTick(input(brewing('b1'), progressOf(progress)));
    assert.deepStrictEqual(tick.commands, [stalled(progress.lastProgressAt, 0)]);
    const under = planTick(input(brewing('b1'), progressOf(idle(19, 600))));
    assert.deepStrictEqual(under.commands, []);
  });

  it('leaves an attempt whose step its recipe file no longer has, and still expires another batch', () => {
    // The step was renamed in the file under the running batch: the real Recipe has no "plan".
    const loaded = loadRecipes({
      recipes: [
        { path: 'recipes/pint.jsonc', text: recipeText('pint', [brewerStep(undefined, 'malt')]) },
      ],
      brewers: [{ path: 'brewers/malt.md', text: brewerText('malt', { stall: { minutes: 1 } }) }],
    });
    assert.ok(loaded.valid);
    const events = [...brewing('b1'), ...brewing('b2', past)];
    const tick = planTick({
      ...input(events, { ...progressOf(idle(600, 600)), due: [dueAt('b2')] }),
      recipes: loaded.recipes,
    });
    assert.deepStrictEqual(tick.commands, [expire('b2')]);
  });

  it('leaves an attempt the runner reports nothing about', () => {
    assert.deepStrictEqual(planTick(input(brewing('b1'))).commands, []);
  });

  it('leaves an attempt that has not started', () => {
    const events = [
      eventBuilders['batch.ordered'](orderOf('b1')),
      recipeChosenBy.label({ batchId: 'b1', recipe: 'pint', reason: 'feature label' }),
      eventBuilders['step.scheduled']({ ...plan('b1'), deadlineAt: ahead }),
    ];
    assert.deepStrictEqual(planTick(input(events, progressOf(idle(600, 600)))).commands, []);
  });

  it('leaves a batch whose recipe the Brewery no longer has', () => {
    const tick = planTick(input(brewing('b1', ahead, 'gone'), progressOf(idle(600, 600))));
    assert.deepStrictEqual(tick.commands, []);
  });

  it('loses rather than stalls an attempt whose lease also expired', () => {
    const lease = leaseOf(plan('b1'));
    const tick = planTick(
      input(brewing('b1'), { ...progressOf(idle(600, 600)), expiredLeases: [lease] }),
    );
    assert.deepStrictEqual(tick.commands, [lose('b1')]);
  });

  it('expires rather than stalls an attempt past its deadline (invariant I5)', () => {
    const tick = planTick(
      input(brewing('b1', past), { ...progressOf(idle(600, 600)), due: [dueAt('b1')] }),
    );
    assert.deepStrictEqual(tick.commands, [expire('b1')]);
  });
});

describe('planTick with one batch that throws (ADR 0328)', () => {
  const boom = new Error('boom');
  /** A recipe whose answers throw for what `throws` names, beside one that reads. */
  const recipes = (throws: 'interactive' | 'stall') => {
    const pint = fakeRecipe({ steps: ['plan', 'implement'], stall });
    return fakeRecipes({
      pint,
      bad: {
        ...pint,
        [throws]: () => {
          throw boom;
        },
      },
    });
  };
  const failure = (batchId: string) => ({ batchId, error: boom });

  it("keeps the other batch's deadline when reading one batch's deadline throws", () => {
    const tick = planTick(
      input([...brewing('b1', past, 'bad'), ...brewing('b2', past)], {
        due: [dueAt('b1'), dueAt('b2')],
        recipes: recipes('interactive'),
      }),
    );
    assert.deepStrictEqual(tick, {
      commands: [expire('b2')],
      releaseLeases: [],
      failed: [failure('b1')],
    });
  });

  it("keeps the expired lease of a lost attempt whose batch threw, and releases the other's", () => {
    const tick = planTick(
      input([...brewing('b1', past, 'bad'), ...brewing('b2')], {
        due: [dueAt('b1')],
        expiredLeases: [leaseOf(plan('b1')), leaseOf(plan('b2'))],
        recipes: recipes('interactive'),
      }),
    );
    assert.deepStrictEqual(tick, {
      commands: [lose('b2')],
      releaseLeases: [leaseOf(plan('b2')).attemptKey],
      failed: [failure('b1')],
    });
  });

  it('still releases an expired lease that holds no started attempt of a batch that threw', () => {
    const key = leaseOf(plan('b1', 7)).attemptKey;
    const tick = planTick(
      input(brewing('b1', past, 'bad'), {
        due: [dueAt('b1')],
        expiredLeases: [leaseOf(plan('b1', 7))],
        recipes: recipes('interactive'),
      }),
    );
    assert.deepStrictEqual(tick.releaseLeases, [key]);
  });

  it('keeps the other batch when reading a stall limit throws', () => {
    const tick = planTick(
      input([...brewing('b1', ahead, 'bad'), ...brewing('b2')], {
        progress: {
          [attemptKey.encode(plan('b1'))]: idle(30),
          [attemptKey.encode(plan('b2'))]: idle(30),
        },
        recipes: recipes('stall'),
      }),
    );
    assert.deepStrictEqual(
      tick.commands.map(({ kind, batchId }) => [kind, batchId]),
      [['stall', 'b2']],
    );
    assert.deepStrictEqual(tick.failed, [failure('b1')]);
  });

  it("keeps the other batch when reading a runner's progress throws", () => {
    const tick = planTick({
      ...input([...brewing('b1'), ...brewing('b2')]),
      progress: {
        progress: (ref) => {
          if (ref.batchId === 'b1') throw boom;
          return idle(30);
        },
      },
    });
    assert.deepStrictEqual(
      tick.commands.map(({ kind, batchId }) => [kind, batchId]),
      [['stall', 'b2']],
    );
    assert.deepStrictEqual(tick.failed, [failure('b1')]);
  });

  it('keeps the other batch when reading the pull request route throws', () => {
    const ale = fakeRecipe({
      steps: ['plan', OPEN],
      actions: { [OPEN]: 'openPullRequest' },
      routes: { [OPEN]: { pull_request: 'plan' } },
      pullRequests: [],
    });
    const tick = planTick(
      input([...openedOnTap('b1', 'bad'), ...openedOnTap('b2'), checksFinished('b2', firstHead)], {
        recipes: fakeRecipes({
          ale,
          bad: {
            ...ale,
            routesTo: () => {
              throw boom;
            },
          },
        }),
      }),
    );
    assert.deepStrictEqual(
      tick.commands.map(({ kind, batchId }) => [kind, batchId]),
      [['fix_pull_request', 'b2']],
    );
    assert.deepStrictEqual(tick.failed, [failure('b1')]);
  });

  it('asks a batch that threw at its deadline nothing more, and fails it once', () => {
    let asked = 0;
    const pint = fakeRecipe({ steps: ['plan', 'implement'], stall });
    const tick = planTick(
      input(brewing('b1', past), {
        due: [dueAt('b1')],
        recipes: fakeRecipes({
          pint: {
            ...pint,
            interactive: () => {
              throw boom;
            },
            stall: (stepId) => {
              asked++;
              return pint.stall(stepId);
            },
          },
        }),
      }),
    );
    assert.equal(asked, 0);
    assert.deepStrictEqual(tick.failed, [failure('b1')]);
  });

  it('says nothing of failures when none threw (regression test)', () => {
    const tick = planTick(input(brewing('b1', past), { due: [dueAt('b1')] }));
    assert.equal('failed' in tick, false);
  });
});

describe('watchFlush (ADR 0024)', () => {
  const deadline = 10 * minute;
  const at = (minutes: number) => new Date(now.getTime() + minutes * minute);

  it('starts watching at the first failed flush', () => {
    assert.deepStrictEqual(watchFlush(undefined, 'failed', now, deadline), {
      watch: { failingSince: now, reported: false },
    });
  });

  it('keeps the time of the first failure while flushes keep failing', () => {
    const watch = { failingSince: now, reported: false };
    assert.deepStrictEqual(watchFlush(watch, 'failed', at(5), deadline), { watch });
  });

  it('reports once when the flushes still fail at the deadline', () => {
    const watch = { failingSince: now, reported: false };
    const reported = { failingSince: now, reported: true };
    assert.deepStrictEqual(watchFlush(watch, 'failed', at(10), deadline), {
      watch: reported,
      overdueSince: now,
    });
    assert.deepStrictEqual(watchFlush(reported, 'failed', at(20), deadline), { watch: reported });
  });

  for (const outcome of ['pushed', 'unchanged'] as const) {
    it(`stops watching when a flush is ${outcome}`, () => {
      const watch = { failingSince: now, reported: true };
      assert.deepStrictEqual(watchFlush(watch, outcome, at(30), deadline), { watch: undefined });
    });
  }
});

describe("planTick: an interactive step's open session has no deadline (ADR 0222)", () => {
  const recipes = fakeRecipes({ lauter: fakeRecipe({ steps: ['plan'], interactive: ['plan'] }) });
  // Far past any deadline: a session left open for a year.
  const later = new Date('2027-10-15T12:00:00.000Z');

  it('does not expire a started attempt of an interactive step, however late', () => {
    const events = brewing('b1', past, 'lauter');
    const tick = planTick({ ...input(events, { due: [dueAt('b1')] }), recipes, now: later });
    assert.deepStrictEqual(tick.commands, []);
  });

  it('still expires a scheduled attempt of an interactive step that no driver started', () => {
    const events = [
      eventBuilders['batch.ordered'](orderOf('b1')),
      recipeChosenBy.label({ batchId: 'b1', recipe: 'lauter', reason: 'feature label' }),
      eventBuilders['step.scheduled']({ ...plan('b1'), deadlineAt: past }),
    ];
    const tick = planTick({ ...input(events, { due: [dueAt('b1')] }), recipes, now: later });
    assert.deepStrictEqual(tick.commands, [expire('b1')]);
  });

  it('still loses a started attempt of an interactive step whose lease expired', () => {
    const events = brewing('b1', past, 'lauter');
    const tick = planTick({
      ...input(events, { due: [dueAt('b1')], expiredLeases: [leaseOf(plan('b1'))] }),
      recipes,
      now: later,
    });
    assert.deepStrictEqual(tick.commands, [lose('b1')]);
  });
});

describe('planTick: a failing check on an open pull request (ADR 0219)', () => {
  const recipes = fakeRecipes({
    ale: fakeRecipe({
      steps: ['plan', OPEN],
      actions: { [OPEN]: 'openPullRequest' },
      routes: { [OPEN]: { pull_request: 'plan' } },
      pullRequests: [],
    }),
    bare: fakeRecipe({
      steps: ['plan', OPEN],
      actions: { [OPEN]: 'openPullRequest' },
      pullRequests: [],
    }),
  });
  const tick = (events: Event[]) => planTick(input(events, { recipes })).commands;
  const fix = (batchId: string, head = firstHead) =>
    ({
      kind: 'fix_pull_request',
      batchId,
      pullRequest: fixPullRequest,
      head,
      cause: { kind: 'checks' },
    }) as const;

  it("sends a batch back whose latest record failed on its push's head", () => {
    assert.deepStrictEqual(tick([...openedOnTap(), checksFinished('b1', firstHead)]), [fix('b1')]);
  });

  it('sends nothing for a record that passed, is pending, or a re-run turned green', () => {
    const green = { ...failedCheck, conclusion: 'success' } as const;
    for (const events of [
      [...openedOnTap(), checksFinished('b1', firstHead, [passedCheck])],
      [...openedOnTap(), checksPending('b1', firstHead)],
      [
        ...openedOnTap(),
        checksFinished('b1', firstHead),
        checksFinished('b1', firstHead, [green, passedCheck]),
      ],
      [...openedOnTap()],
    ]) {
      assert.deepStrictEqual(tick(events), []);
    }
  });

  it("sends nothing for a head that is not the batch's push: a person's", () => {
    assert.deepStrictEqual(tick([...openedOnTap(), checksFinished('b1', secondHead)]), []);
  });

  it('sends nothing for a recipe without onPullRequestFail', () => {
    assert.deepStrictEqual(
      tick([...openedOnTap('b1', 'bare'), checksFinished('b1', firstHead)]),
      [],
    );
  });

  it('sends nothing for an ended pull request, or a paused order until it is continued', () => {
    const failed = [...openedOnTap(), checksFinished('b1', firstHead)];
    const ended = eventBuilders['pull_request.ended']({
      batchId: 'b1',
      pullRequest: fixPullRequest,
      state: 'closed',
    });
    const paused = eventBuilders['order.paused']({
      order: { issue: 100 },
      by: 'ada',
      via: 'terminal',
    });
    const continued = eventBuilders['order.continued']({
      order: { issue: 100 },
      by: 'ada',
      via: 'terminal',
    });
    assert.deepStrictEqual(tick([...failed, ended]), []);
    assert.deepStrictEqual(tick([...failed, paused]), []);
    assert.deepStrictEqual(tick([...failed, paused, continued]), [fix('b1')]);
  });

  it('sends a round back from its new head only when that head failed', () => {
    const round = [
      ...openedOnTap(),
      checksFinished('b1', firstHead),
      ...fixRound('b1', firstHead, secondHead),
    ];
    assert.deepStrictEqual(tick(round), []);
    assert.deepStrictEqual(tick([...round, checksFinished('b1', secondHead, [passedCheck])]), []);
    assert.deepStrictEqual(tick([...round, checksFinished('b1', secondHead)]), [
      fix('b1', secondHead),
    ]);
  });

  it('sends nothing once a round found the branch moved', () => {
    const moved = [
      ...openedOnTap(),
      checksFinished('b1', firstHead),
      ...fixRound('b1', firstHead, secondHead).map((event) =>
        event.type === 'effect.applied'
          ? pushed('b1', secondHead, 2, { moved: 'e'.repeat(40) })
          : event,
      ),
      checksFinished('b1', secondHead),
    ];
    assert.deepStrictEqual(tick(moved), []);
  });

  it('sends nothing once a round found the branch gone', () => {
    const gone = [
      ...openedOnTap(),
      checksFinished('b1', firstHead),
      ...fixRound('b1', firstHead, secondHead).map((event) =>
        event.type === 'effect.applied' ? pushed('b1', secondHead, 2, { gone: true }) : event,
      ),
      checksFinished('b1', secondHead),
    ];
    assert.deepStrictEqual(tick(gone), []);
  });

  it('sends nothing while the whole Brewery is paused, and sends it once continued', () => {
    const failed = [...openedOnTap(), checksFinished('b1', firstHead)];
    const all = eventBuilders['order.paused']({ by: 'ada', via: 'terminal' });
    const continued = eventBuilders['order.continued']({ by: 'ada', via: 'terminal' });
    assert.deepStrictEqual(tick([...failed, all]), []);
    assert.deepStrictEqual(tick([...failed, all, continued]), [fix('b1')]);
  });

  describe('while the Brewery winds down (#1239)', () => {
    const failed = [...openedOnTap(), checksFinished('b1', firstHead)];
    const winding = windDownStarted();
    const ended = windDownEnded();

    it('sends nothing for a failing check of a batch on tap: its fix round waits for the next serve', () => {
      assert.deepStrictEqual(tick([...failed, winding]), []);
    });

    it('sends nothing for a failure that came after the wind-down began', () => {
      assert.deepStrictEqual(
        tick([...openedOnTap(), winding, checksFinished('b1', firstHead)]),
        [],
      );
    });

    it('sends the fix round it held once the wind-down ended', () => {
      assert.deepStrictEqual(tick([...failed, winding, ended]), [fix('b1')]);
    });
  });

  it("sends nothing once a person's skip left the failed head as it is, nor for a person's head after it", () => {
    const skipped: Event[] = [
      ...openedOnTap(),
      checksFinished('b1', firstHead),
      ...fixRound('b1', firstHead, secondHead),
      checksFinished('b1', secondHead),
      eventBuilders['batch.stuck']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: 'b1',
        reason: {
          kind: 'pull_request_failed',
          stepId: OPEN,
          pullRequest: fixPullRequest,
          head: secondHead,
          rounds: 1,
          failed: [{ name: failedCheck.name, conclusion: 'failure' }],
          more: 0,
        },
        options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
        remindAt: ahead,
      }),
      eventBuilders['batch.resumed']({ batchId: 'b1', by: 'ada', via: 'terminal', action: 'skip' }),
      eventBuilders['batch.on_tap']({ batchId: 'b1', pullRequests: [fixPullRequest] }),
    ];
    assert.deepStrictEqual(tick(skipped), []);
    assert.deepStrictEqual(tick([...skipped, checksFinished('b1', 'f'.repeat(40))]), []);
  });
});

describe('planTick: a failing check on the merged tree (ADR 0226)', () => {
  const recipes = fakeRecipes({
    ale: fakeRecipe({
      steps: ['plan', OPEN],
      actions: { [OPEN]: 'openPullRequest' },
      routes: { [OPEN]: { pull_request: 'plan' } },
      pullRequests: [],
    }),
    bare: fakeRecipe({
      steps: ['plan', OPEN],
      actions: { [OPEN]: 'openPullRequest' },
      pullRequests: [],
    }),
  });
  const tick = (events: Event[]) => planTick(input(events, { recipes })).commands;
  const fix = (head = firstHead, tip = baseTip) =>
    ({
      kind: 'fix_pull_request',
      batchId: 'b1',
      pullRequest: fixPullRequest,
      head,
      cause: { kind: 'merged_check', tip },
    }) as const;

  it("sends a batch back whose latest base check of its push's head failed on the merged tree", () => {
    assert.deepStrictEqual(tick([...openedOnTap(), baseChecked('b1', firstHead)]), [fix()]);
  });

  it('sends it back for the merged tree first when the checks on its head failed too', () => {
    const both = [...openedOnTap(), checksFinished('b1', firstHead), baseChecked('b1', firstHead)];
    assert.deepStrictEqual(tick(both), [fix()]);
  });

  it('sends nothing for a check without a head, one that did not run, a pass after it, or a recipe without the route', () => {
    const tip2 = 'f'.repeat(40);
    for (const events of [
      [...openedOnTap(), baseChecked('b1', undefined)],
      [...openedOnTap(), baseChecked('b1', firstHead, baseTip, { unchecked: 'no worktree' })],
      [...openedOnTap(), baseChecked('b1', firstHead), baseChecked('b1', firstHead, tip2, {})],
      [...openedOnTap(), baseChecked('b1', secondHead)],
      [...openedOnTap('b1', 'bare'), baseChecked('b1', firstHead)],
    ]) {
      assert.deepStrictEqual(tick(events), []);
    }
  });

  it("sends nothing for the old head's failure once the fix round pushed a new head", () => {
    const round = [
      ...openedOnTap(),
      baseChecked('b1', firstHead),
      ...fixRound('b1', firstHead, secondHead, 2, fixPullRequest, baseTip),
    ];
    assert.deepStrictEqual(tick(round), []);
    assert.deepStrictEqual(tick([...round, baseChecked('b1', secondHead, 'f'.repeat(40))]), [
      fix(secondHead, 'f'.repeat(40)),
    ]);
  });

  it('sends the checks on the head back once the merged tree passes again', () => {
    const passed = [
      ...openedOnTap(),
      checksFinished('b1', firstHead),
      baseChecked('b1', firstHead),
      baseChecked('b1', firstHead, 'f'.repeat(40), {}),
    ];
    assert.deepStrictEqual(tick(passed), [
      {
        kind: 'fix_pull_request',
        batchId: 'b1',
        pullRequest: fixPullRequest,
        head: firstHead,
        cause: { kind: 'checks' },
      },
    ]);
  });
});

describe('planTick: a conflict with the moved base (ADR 0244)', () => {
  const recipes = fakeRecipes({
    ale: fakeRecipe({
      steps: ['plan', OPEN],
      actions: { [OPEN]: 'openPullRequest' },
      routes: { [OPEN]: { pull_request: 'plan' } },
      pullRequests: [],
    }),
  });
  const tick = (events: Event[]) => planTick(input(events, { recipes })).commands;
  const conflicted = (head: string, tip = baseTip) =>
    baseChecked('b1', head, tip, { conflicts: ['src/a.ts'] });
  const fix = {
    kind: 'fix_pull_request',
    batchId: 'b1',
    pullRequest: fixPullRequest,
    head: firstHead,
    cause: { kind: 'conflict', tip: baseTip },
  } as const;

  for (const { name, events, sent } of [
    {
      name: 'its latest base check of the head conflicts',
      events: [conflicted(firstHead)],
      sent: [fix],
    },
    {
      name: 'it conflicts and the checks on its head failed too',
      events: [checksFinished('b1', firstHead), conflicted(firstHead)],
      sent: [fix],
    },
  ]) {
    it(`sends the batch back with the conflict when ${name}`, () => {
      assert.deepStrictEqual(tick([...openedOnTap(), ...events]), sent);
    });
  }
});
