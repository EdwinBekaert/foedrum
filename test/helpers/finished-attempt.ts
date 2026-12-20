// An attempt that ran and recorded what it received, for tests that fold a batch from events.

import type { Event, Receipt } from '../../src/schemas/events.ts';
import type { HouseYeastSelection } from '../../src/schemas/house-yeast.ts';
import { eventBuilders } from './events.ts';

const at = '2026-10-15T12:00:00.000Z';

/** Attempt `n` of `stepId` in `batchId`, scheduled, started and finished with `more`. */
export const finishedAttempt = (
  batchId: string,
  stepId: string,
  n: number,
  more: {
    houseYeast?: HouseYeastSelection;
    receipt?: Receipt;
    outcome?: Extract<Event, { type: 'step.finished' }>['outcome'];
  } = {},
): Event[] => {
  const ref = { batchId, stepId, attempt: n };
  return [
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
    eventBuilders['step.started']({ ...ref, at }),
    eventBuilders['step.finished']({ ...ref, at, ...more }),
  ];
};
