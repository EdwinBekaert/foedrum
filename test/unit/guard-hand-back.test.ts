// The step the Gauger's success goes back to after the tests guard's hand-over: the refused step,
// when the refused round had a route; each condition rejects on its own.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { handedBackOf } from '../../src/engine/guard-refusal.ts';
import type { Event, ScheduleRoute } from '../../src/schemas/events.ts';
import {
  failedBrewerAttempt,
  guardRefusedAttempt,
  scheduledAttempt,
  startedAttempt,
  succeededAttempt,
} from '../helpers/commit-round-events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const TIP = 'c'.repeat(40);
const tasteRoute: ScheduleRoute = { from: 'taste', why: 'findings' };
const handOver: ScheduleRoute = { from: 'implement', why: 'failed' };

/** The batch of `events`, after the order and its recipe choice. */
const batchOf = (events: Event[]) => {
  const state = fold([
    eventBuilders['batch.ordered']({
      batchId: 'b1',
      order: { issue: 100 },
      routeBy: '2026-12-31T00:00:00.000Z',
    }),
    recipeChosenBy.label({
      batchId: 'b1',
      recipe: 'deep-brew',
      reason: 'a shared path',
      source: 'label',
    }),
    ...events,
  ]);
  const batch = state.batches.get('b1');
  assert.ok(batch !== undefined);
  return batch;
};

/** The Cellarman's attempt 1 under `route`, which ended as `end`, then the Gauger's hand-over round. */
const handedOver = (route: ScheduleRoute | undefined, end: Event[]): Event[] => [
  scheduledAttempt('implement', 1, route),
  startedAttempt('implement', 1, TIP),
  ...end,
  scheduledAttempt('gauge', 1, handOver),
  startedAttempt('gauge', 1, TIP),
];

describe('the step the Gauger goes back to after a guard hand-over (ADR 0552)', () => {
  it('is the refused step when the refused round had a route', () => {
    const batch = batchOf(handedOver(tasteRoute, [guardRefusedAttempt('implement', 1)]));
    assert.equal(handedBackOf(batch, 'gauge', 1), 'implement');
  });

  it('is none when the refused attempt was a first attempt with no route', () => {
    const batch = batchOf(handedOver(undefined, [guardRefusedAttempt('implement', 1)]));
    assert.equal(handedBackOf(batch, 'gauge', 1), undefined);
  });

  it('is none when the refused step failed for a reason that is not the guard', () => {
    const batch = batchOf(handedOver(tasteRoute, [failedBrewerAttempt('implement', 1)]));
    assert.equal(handedBackOf(batch, 'gauge', 1), undefined);
  });

  it('is none when the step the failed route names succeeded', () => {
    const batch = batchOf(handedOver(tasteRoute, [succeededAttempt('implement', 1, TIP)]));
    assert.equal(handedBackOf(batch, 'gauge', 1), undefined);
  });

  it('is none when the step the failed route names has not finished its latest attempt', () => {
    const batch = batchOf(handedOver(tasteRoute, []));
    assert.equal(handedBackOf(batch, 'gauge', 1), undefined);
  });

  it('is none when the step the failed route names has no attempt in the batch', () => {
    const batch = batchOf([
      scheduledAttempt('gauge', 1, { from: 'lost', why: 'failed' }),
      startedAttempt('gauge', 1, TIP),
    ]);
    assert.equal(handedBackOf(batch, 'gauge', 1), undefined);
  });

  it("is none for a round a Taster's findings sent", () => {
    const batch = batchOf([
      scheduledAttempt('implement', 1, tasteRoute),
      startedAttempt('implement', 1, TIP),
      guardRefusedAttempt('implement', 1),
      scheduledAttempt('gauge', 1, tasteRoute),
      startedAttempt('gauge', 1, TIP),
    ]);
    assert.equal(handedBackOf(batch, 'gauge', 1), undefined);
  });

  it('is none for a round no route sent', () => {
    const batch = batchOf([scheduledAttempt('gauge', 1), startedAttempt('gauge', 1, TIP)]);
    assert.equal(handedBackOf(batch, 'gauge', 1), undefined);
  });

  it('is none for a step the batch has no attempt of, though another step was handed over', () => {
    const batch = batchOf(handedOver(tasteRoute, [guardRefusedAttempt('implement', 1)]));
    assert.equal(handedBackOf(batch, 'brett', 1), undefined);
  });
});
