// The events of a batch of issue 100 that waits at a stop of its first step, for tests of what a
// person answers to it.

import type { Event, StuckOption, StuckReason } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from './events.ts';

const at = '2026-10-15T12:00:00.000Z';

/**
 * Batch `batchId` of issue 100 of `recipe`, Stuck at `reason`, which names its step, with the
 * options a person has there.
 */
export const stuckAtEvents = (
  recipe: string,
  reason: StuckReason,
  options: StuckOption[] = ['answer', 'cancel'],
  batchId = '100-1',
): Event[] => {
  const stepId = 'stepId' in reason ? reason.stepId : 'plan';
  return [
    eventBuilders['batch.ordered']({ batchId, order: { issue: 100 }, routeBy: at }),
    recipeChosenBy.label({ batchId, recipe, reason: 'label' }),
    eventBuilders['step.scheduled']({ batchId, stepId, attempt: 1, deadlineAt: at }),
    eventBuilders['step.started']({ batchId, stepId, attempt: 1, at }),
    eventBuilders['batch.stuck']({
      batchId,
      reason,
      options,
      remindAt: '2026-10-17T12:00:00.000Z',
      at,
    }),
  ];
};
