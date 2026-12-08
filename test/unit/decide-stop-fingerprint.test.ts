// The fingerprint every `batch.stuck` that decide makes carries (ADR 1308a): the one of its reason,
// on the stop and on each reminder of it.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { stopFingerprint } from '../../src/engine/stop-fingerprint.ts';
import type { Event, StuckReason } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';

const day = 24 * hour;
const now = new Date('2026-10-15T12:00:00.000Z');
const context: Context = {
  now,
  reminderMs: 2 * day,
  routingMs: hour,
  recipes: fakeRecipes({ pint: fakeRecipe({ steps: ['plan', 'implement'] }) }),
};

const brewing = (): Event[] => [
  eventBuilders['batch.ordered']({
    batchId: 'b1',
    order: { issue: 100 },
    routeBy: '2026-12-31T00:00:00.000Z',
  }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'pint', reason: 'feature label' }),
  eventBuilders['step.scheduled']({
    batchId: 'b1',
    stepId: 'plan',
    attempt: 1,
    deadlineAt: '2026-10-15T11:00:00.000Z',
  }),
  eventBuilders['step.started']({
    batchId: 'b1',
    stepId: 'plan',
    attempt: 1,
    at: '2026-10-15T10:30:00.000Z',
  }),
];

/** The one event decide made of `command` on the log `events`, as the fields of a `batch.stuck`. */
const stuckBy = (events: Event[], command: Command) => {
  const decision = decide(fold(events), command, context);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  const [event, ...rest] = decision.kind === 'accepted' ? decision.events : [];
  assert.equal(rest.length, 0);
  assert.equal(event?.type, 'batch.stuck');
  return event as Extract<Event, { type: 'batch.stuck' }> & { fingerprint?: unknown };
};

describe('the fingerprint decide records on a stop (ADR 1308a)', () => {
  it('is the fingerprint of the reason of a deadline that passed', () => {
    const event = stuckBy(brewing(), { kind: 'expire', batchId: 'b1', stepId: 'plan', attempt: 1 });
    assert.equal(event.reason.kind, 'deadline_passed');
    assert.equal(event.fingerprint, stopFingerprint(event.reason));
  });

  it('is the fingerprint of the reason of an attempt that stalled', () => {
    const event = stuckBy(brewing(), {
      kind: 'stall',
      batchId: 'b1',
      stepId: 'plan',
      attempt: 1,
      lastProgressAt: new Date('2026-10-15T11:40:00.000Z'),
      turnsWithoutProgress: 60,
    });
    assert.equal(event.reason.kind, 'stalled');
    assert.equal(event.fingerprint, stopFingerprint(event.reason));
  });

  it('differs between stops of another kind', () => {
    const expired = stuckBy(brewing(), {
      kind: 'expire',
      batchId: 'b1',
      stepId: 'plan',
      attempt: 1,
    });
    const stalled = stuckBy(brewing(), {
      kind: 'stall',
      batchId: 'b1',
      stepId: 'plan',
      attempt: 1,
      lastProgressAt: new Date('2026-10-15T11:40:00.000Z'),
      turnsWithoutProgress: 60,
    });
    assert.equal(typeof expired.fingerprint, 'string');
    assert.notEqual(expired.fingerprint, stalled.fingerprint);
  });

  it('stays the one of the stop on each reminder of it', () => {
    const stop = stuckBy(brewing(), { kind: 'expire', batchId: 'b1', stepId: 'plan', attempt: 1 });
    const due = {
      ...stop,
      options: [...stop.options],
      remindAt: '2026-10-15T11:00:00.000Z',
    } as Event;
    const reminder = stuckBy([...brewing(), due], { kind: 'remind', batchId: 'b1' });
    assert.deepEqual(reminder.reason, stop.reason);
    assert.equal(typeof stop.fingerprint, 'string');
    assert.equal(reminder.fingerprint, stop.fingerprint);
  });

  it('is the one of the reason on a reminder, whichever reason the batch is Stuck on', () => {
    const reason: StuckReason = { kind: 'waiting_for_session', stepId: 'plan' };
    const stuck = {
      ...eventBuilders['batch.stuck']({
        batchId: 'b1',
        reason,
        options: ['retry', 'cancel'],
        remindAt: '2026-10-15T11:00:00.000Z',
        at: '2026-10-15T10:00:00.000Z',
      }),
      fingerprint: stopFingerprint(reason),
    } as Event;
    const reminder = stuckBy([...brewing(), stuck], { kind: 'remind', batchId: 'b1' });
    assert.equal(reminder.fingerprint, stopFingerprint(reason));
  });
});
