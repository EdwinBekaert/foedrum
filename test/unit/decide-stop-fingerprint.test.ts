// The fingerprint of a stop decide makes (ADR 1308a): decide stores none on the `batch.stuck`, and
// the fold gives the stop the fingerprint of the reason decide recorded, on the stop and after
// each reminder of it.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { stopFingerprint } from '../../src/engine/stop-fingerprint.ts';
import type { Event } from '../../src/schemas/events.ts';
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
  return event as Extract<Event, { type: 'batch.stuck' }>;
};

const expire: Command = { kind: 'expire', batchId: 'b1', stepId: 'plan', attempt: 1 };
const stall: Command = {
  kind: 'stall',
  batchId: 'b1',
  stepId: 'plan',
  attempt: 1,
  lastProgressAt: new Date('2026-10-15T11:40:00.000Z'),
  turnsWithoutProgress: 60,
};

const stopsAfter = (events: Event[]) => fold(events).batches.get('b1')?.stops;

describe('the fingerprint of a stop decide makes (ADR 1308a)', () => {
  it('is not stored on the batch.stuck decide makes', () => {
    const event = stuckBy(brewing(), expire);
    assert.equal(Object.hasOwn(event, 'fingerprint'), false);
  });

  it('is the fingerprint of the reason of a deadline that passed, once folded', () => {
    const event = stuckBy(brewing(), expire);
    assert.equal(event.reason.kind, 'deadline_passed');
    assert.deepEqual(
      stopsAfter([...brewing(), event])?.map(({ fingerprint }) => fingerprint),
      [stopFingerprint(event.reason)],
    );
  });

  it('is the fingerprint of the reason of an attempt that stalled, once folded', () => {
    const event = stuckBy(brewing(), stall);
    assert.equal(event.reason.kind, 'stalled');
    assert.deepEqual(
      stopsAfter([...brewing(), event])?.map(({ fingerprint }) => fingerprint),
      [stopFingerprint(event.reason)],
    );
  });

  it('differs between stops of another kind', () => {
    const [expired] = stopsAfter([...brewing(), stuckBy(brewing(), expire)]) ?? [];
    const [stalled] = stopsAfter([...brewing(), stuckBy(brewing(), stall)]) ?? [];
    assert.equal(typeof expired?.fingerprint, 'string');
    assert.notEqual(expired?.fingerprint, stalled?.fingerprint);
  });

  it('stays the one of the stop after a reminder of it, which stores none either', () => {
    const stop = stuckBy(brewing(), expire);
    const due = { ...stop, options: [...stop.options], remindAt: '2026-10-15T11:00:00.000Z' };
    const reminder = stuckBy([...brewing(), due], { kind: 'remind', batchId: 'b1' });
    assert.equal(Object.hasOwn(reminder, 'fingerprint'), false);
    assert.deepEqual(stopsAfter([...brewing(), due, reminder]), [
      { order: 1, fingerprint: stopFingerprint(stop.reason), reason: stop.reason },
    ]);
  });
});
