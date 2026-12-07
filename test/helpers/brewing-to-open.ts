// The events of batch 12-1 of acme/api whose implement step succeeded and whose open-pull-request
// step has started, folded: what the openPullRequest action's `due` reads (ADR 0071).

import { fold, type State } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from './events.ts';

export const OPENING_ACTION = { batchId: '12-1', stepId: 'open-pull-request', attempt: 1 };

/** The state with `later` events after the open-pull-request step started. */
export const brewingToOpen = (...later: Event[]): State => brewingToOpenAfter([], ...later);

/** The state with `before` events ahead of the batch's order, and `later` ones after the step started. */
export const brewingToOpenAfter = (before: Event[], ...later: Event[]): State => {
  const events: Event[] = [
    ...before,
    eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 } }),
    recipeChosenBy.label({ batchId: '12-1', recipe: 'ale', reason: 'label' }),
    eventBuilders['step.scheduled']({
      batchId: '12-1',
      stepId: 'implement',
      deadlineAt: '2026-10-15T13:00:00.000Z',
    }),
    eventBuilders['step.started']({
      batchId: '12-1',
      stepId: 'implement',
      worktree: {
        repo: 'acme/api',
        path: '/work/acme.api/12-1/implement/1',
        branch: 'foedrum/12-1/implement/1',
        commit: 'd'.repeat(40),
      },
    }),
    eventBuilders['step.finished']({
      batchId: '12-1',
      stepId: 'implement',
      outcome: {
        kind: 'succeeded',
        output: { status: 'done', summary: 'Added --json', assumptions: [] },
      },
    }),
    eventBuilders['step.scheduled']({
      batchId: '12-1',
      stepId: 'open-pull-request',
      deadlineAt: '2026-10-15T14:00:00.000Z',
    }),
    eventBuilders['step.started']({ batchId: '12-1', stepId: 'open-pull-request' }),
    ...later,
  ];
  return fold(events);
};
