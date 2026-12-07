// Runs the attempts a findings answer schedules to their ends, for tests of the rounds it sends the
// batch back for (ADR 0506): the answer's own events are the helpers' of gauger-answer-stop.ts.

import assert from 'node:assert/strict';
import type { Context, Ending } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from './events.ts';
import { accepted, at, scheduledBy } from './gauger-answer-stop.ts';

export const batchId = 'b1';

/** `events` with the attempt of `stepId` they scheduled last started and then ended as `ending`. */
export const ended = (
  events: readonly Event[],
  stepId: string,
  ending: Ending,
  on: Context,
): Event[] => {
  const scheduled = scheduledBy(events).findLast((event) => event.stepId === stepId);
  assert.ok(scheduled !== undefined, `${stepId} is scheduled`);
  const { attempt } = scheduled;
  const before: Event[] = [
    ...events,
    eventBuilders['step.started']({ at, batchId, stepId, attempt }),
  ];
  return [...before, ...accepted(before, { kind: 'finish', batchId, stepId, attempt, ending }, on)];
};

/** The batch `events` fold to. */
export const batchOf = (events: readonly Event[]) => {
  const batch = fold(events).batches.get(batchId);
  assert.ok(batch !== undefined, 'the batch is folded');
  return batch;
};
