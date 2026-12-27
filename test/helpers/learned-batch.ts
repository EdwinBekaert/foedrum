// A learning batch on tap: its write step opened the pull requests, which its lane does not hold.

import { effectKey } from '../../src/engine/effect-key.ts';
import { type Event, pullRequestOf } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from './events.ts';
import { fakeRecipe, fakeRecipes } from './fake-recipes.ts';

/** The learning recipe: its one step writes, and opens the pull requests itself. */
export const learningRecipe = fakeRecipe({
  steps: ['write'],
  actions: { write: 'writeLearnings' },
  pullRequests: [],
});

export const learningRecipes = fakeRecipes({ repitch: learningRecipe });

/** Batch `batchId` of Brewery issue `issue`, whose write step opened `pullRequests` at `at`. */
export const learnedBatch = (
  batchId: string,
  issue: number,
  pullRequests: readonly string[],
  at = '2026-10-15T12:00:00.000Z',
): Event[] => {
  const ref = { batchId, stepId: 'write', attempt: 1 };
  return [
    eventBuilders['batch.ordered']({ batchId, order: { issue }, routeBy: at }),
    recipeChosenBy.label({ batchId, recipe: 'repitch', reason: 'label' }),
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
    eventBuilders['step.started']({ ...ref, at }),
    ...pullRequests.map((url) =>
      eventBuilders['effect.applied']({
        key: effectKey.encode({ ...ref, effect: `pull_request:${pullRequestOf(url).repo}` }),
        result: url,
      }),
    ),
    eventBuilders['step.finished']({
      ...ref,
      at,
      outcome: { kind: 'succeeded', output: { pullRequests: [...pullRequests] } },
    }),
    eventBuilders['batch.on_tap']({ batchId, pullRequests: [] }),
  ];
};
