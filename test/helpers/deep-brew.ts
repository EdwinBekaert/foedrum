// A batch of the default `deep-brew` recipe whose one step is scheduled, or started, as events: for
// the tests that read the check slots through the real recipes.

import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from './events.ts';

const startedAt = '2026-10-15T12:00:00.000Z';
const deadlineAt = '2026-12-31T00:00:00.000Z';

/** The events of batch `<issue>-1`, whose `stepId` is scheduled, and started when `started`. */
export const deepBrewStep = (
  issue: number,
  stepId: 'green' | 'mutants',
  started: boolean,
): Event[] => {
  const batchId = `${issue}-1`;
  return [
    eventBuilders['batch.ordered']({ batchId, order: { issue }, routeBy: deadlineAt }),
    recipeChosenBy.label({ batchId, recipe: 'deep-brew', reason: 'label' }),
    eventBuilders['step.scheduled']({ batchId, stepId, deadlineAt }),
    ...(started ? [eventBuilders['step.started']({ at: startedAt, batchId, stepId })] : []),
  ];
};
