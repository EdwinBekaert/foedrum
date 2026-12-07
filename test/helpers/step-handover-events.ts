// The events of a batch whose earlier step has finished and whose current step has just started, for
// tests of a check step that read the batch's worktrees and commits from the folded state.

import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from './events.ts';

const batchId = '12-1';
const at = '2026-11-30T11:00:00.000Z';
const deadlineAt = '2026-11-30T12:30:00.000Z';

/** A step's worktree: where it ran, its branch and the commit it started from. */
export interface StepTree {
  stepId: string;
  path: string;
  branch: string;
  commit: string;
}

export interface StepHandover {
  recipe: string;
  /** The finished step, with the commit it ended on when it left one. */
  earlier: StepTree & { tip?: string };
  /** The step that has started (attempt 1) and not finished. */
  current: StepTree;
}

const started = (tree: StepTree): Event =>
  eventBuilders['step.started']({
    at,
    batchId,
    stepId: tree.stepId,
    worktree: { repo: 'acme/api', path: tree.path, branch: tree.branch, commit: tree.commit },
  });

const scheduled = (stepId: string): Event =>
  eventBuilders['step.scheduled']({ batchId, stepId, deadlineAt });

export const stepHandoverEvents = ({ recipe, earlier, current }: StepHandover): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId, recipe, reason: 'l' }),
  scheduled(earlier.stepId),
  started(earlier),
  eventBuilders['step.finished']({
    at,
    batchId,
    stepId: earlier.stepId,
    outcome: { kind: 'succeeded', output: null },
    ...(earlier.tip === undefined ? {} : { tip: earlier.tip }),
  }),
  scheduled(current.stepId),
  started(current),
];
