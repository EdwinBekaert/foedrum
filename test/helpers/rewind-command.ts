// The events and the command of a rewind the decider answers, for batch b1 of issue 100 on the pint
// recipe, stuck after its implement step.

import type { Command, Context } from '../../src/engine/decide.ts';
import { decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from './events.ts';

export const now = new Date('2026-10-15T12:00:00.000Z');
const noon = now.toISOString();
export const inAnHour = '2026-10-15T13:00:00.000Z';
const sha = 'a'.repeat(40);
const by = { by: 'octocat', via: 'comment' } as const;

export const ordered = eventBuilders['batch.ordered']({
  batchId: 'b1',
  order: { issue: 100 },
  routeBy: '2026-12-31T00:00:00.000Z',
});
export const chosen = recipeChosenBy.label({
  batchId: 'b1',
  recipe: 'pint',
  reason: 'feature label',
});

/** The first attempt of `stepId`, scheduled, started and ended as `kind`. */
export const ranTo = (stepId: string, kind: 'succeeded' | 'failed'): Event[] => [
  eventBuilders['step.scheduled']({ batchId: 'b1', stepId, attempt: 1, deadlineAt: inAnHour }),
  eventBuilders['step.started']({ at: noon, batchId: 'b1', stepId, attempt: 1 }),
  eventBuilders['step.finished']({
    at: noon,
    batchId: 'b1',
    stepId,
    attempt: 1,
    outcome:
      kind === 'succeeded'
        ? { kind, output: null }
        : { kind, retryable: false, reason: 'tests fail' },
  }),
];

export const stuckOnImplement = eventBuilders['batch.stuck']({
  at: noon,
  batchId: 'b1',
  reason: { kind: 'deadline_passed', stepId: 'implement', deadlineAt: inAnHour },
  options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
  remindAt: '2026-10-17T12:00:00.000Z',
});

export const rewindTo = (toStepId: string): Command => ({
  kind: 'rewind',
  batchId: 'b1',
  toStepId,
  shas: { 'acme/api': sha },
  ...by,
});

/** The first attempt of `stepId`, as a rewind schedules it. */
export const scheduled = (stepId: string) =>
  eventBuilders['step.scheduled']({ batchId: 'b1', stepId, attempt: 1, deadlineAt: inAnHour });

export const rewound = (toStepId: string) =>
  eventBuilders['batch.rewound']({ batchId: 'b1', toStepId, ...by, shas: { 'acme/api': sha } });

/** What the decider answers to a rewind to `toStepId` of the batch after `events`, stuck. */
export const answerTo = (context: Context, events: Event[], toStepId: string) =>
  decide(fold([ordered, chosen, ...events, stuckOnImplement]), rewindTo(toStepId), context);
