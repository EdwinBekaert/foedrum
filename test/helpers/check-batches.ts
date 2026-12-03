// Batches whose one step is scheduled or started, as events, for the tests of the cap on check
// steps (ADR 0526): a recipe whose `green` is a check step and one whose `plan` is a brewer's.

import type { Event } from '../../src/schemas/events.ts';
import { fakeRecipe, fakeRecipes } from './fake-recipes.ts';

/** `checked`: one check step, `green`; `planned`: one brewer step, `plan`. */
export const checkRecipes = fakeRecipes({
  checked: fakeRecipe({ steps: ['green'], checks: ['green'] }),
  planned: fakeRecipe({ steps: ['plan'] }),
});

export interface StepBatch {
  /** `checked` by default. */
  recipe?: 'checked' | 'planned';
  deadlineAt: string;
  /** Started at this time; scheduled only without it. */
  startedAt?: string;
}

/** The events of `batchId`, brewing its recipe's one step, attempt 1. */
export const stepBatch = (
  batchId: string,
  { recipe = 'checked', deadlineAt, startedAt }: StepBatch,
): Event[] => {
  const stepId = recipe === 'checked' ? 'green' : 'plan';
  return [
    {
      type: 'batch.ordered',
      batchId,
      order: { issue: Number(batchId.replace(/\D/g, '')) },
      routeBy: deadlineAt,
    },
    { type: 'batch.recipe_chosen', batchId, recipe, reason: 'label', source: 'label' },
    { type: 'step.scheduled', batchId, stepId, attempt: 1, deadlineAt },
    ...(startedAt === undefined
      ? []
      : [{ type: 'step.started', at: startedAt, batchId, stepId, attempt: 1 } as const]),
  ];
};
