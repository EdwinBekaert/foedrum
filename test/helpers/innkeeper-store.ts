// The Innkeeper's attempt a guidance proof runs again (ADR 1455), as the events of a store hold it.

import type { Event } from '../../src/schemas/events.ts';
import type { Question } from '../../src/schemas/step-outcome.ts';
import { attemptReadEvent, eventBuilders, recipeChosenBy } from './events.ts';

const at = '2026-10-15T12:00:00.000Z';

/** What the Innkeeper asked of an order: the recipe it suggests, among two. */
export const innkeeperAsked = (recommended = 'deep-brew'): Question => ({
  q: `Which recipe brews #7? Suggested: ${recommended}: the change reaches every batch`,
  options: ['deep-brew', 'nip'],
  recommended,
  whyBlocking: 'The recipe decides what runs next',
});

/**
 * Batch `batchId` of issue 7, in `recipe` unless that is null, whose attempt 1 of `innkeep` started
 * in a worktree, read its inputs and ended with the Innkeeper's question.
 */
export const innkeeperEvents = (batchId: string, recipe: string | null = 'mash-in'): Event[] => {
  const ref = { batchId, stepId: 'innkeep', attempt: 1 };
  return [
    eventBuilders['batch.ordered']({ batchId, order: { issue: 7 } }),
    ...(recipe === null ? [] : [recipeChosenBy.label({ batchId, recipe, reason: 'label' })]),
    eventBuilders['step.scheduled'](ref),
    eventBuilders['step.started']({
      ...ref,
      at,
      worktree: {
        repo: 'acme/web',
        path: `work/${batchId}`,
        branch: `foedrum/${batchId}`,
        commit: 'c'.repeat(40),
      },
    }),
    attemptReadEvent({ ...ref, at }),
    eventBuilders['step.finished']({
      ...ref,
      at,
      outcome: { kind: 'needs_input', questions: [innkeeperAsked()] },
    }),
  ];
};
