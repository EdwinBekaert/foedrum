// The batch a findings stop leaves, for tests of what a person answers to it: a recipe
// whose Taster sends its findings back to implement once, and the two findings still open after
// that round, numbered 1 and 2 as `foedrum stuck` lists them.

import type { Ending } from '../../src/engine/decide.ts';
import type { Event, ScheduleRoute, StuckReason } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from './events.ts';
import { stored } from './stored-finding.ts';

/** Finding 1 of the stop. */
export const noDeadline = {
  file: 'src/a.ts',
  line: 3,
  severity: 'major',
  why: 'the poll has no deadline',
  introduced: true,
  confidence: 0.9,
} as const;
/** Finding 2 of the stop. */
export const longName = {
  file: 'src/b.ts',
  line: 9,
  severity: 'minor',
  why: 'the helper has a long name',
  introduced: true,
  confidence: 0.4,
} as const;

/** The Taster's findings, in the order a stop numbers them. */
export const openFindings = [noDeadline, longName] as const;

/** How a Taster ends that asks for changes with these two findings. */
export const findingsEnding = (): Ending => ({
  kind: 'blocked',
  blockerKind: 'findings',
  summary: 'the Taster asks for changes',
  findings: openFindings.map((finding) => ({ ...finding })),
});

/** The reason of a batch Stuck at taste after its one round back, with both findings open. */
export const findingsStopReason = (): Extract<StuckReason, { kind: 'blocked' }> => ({
  kind: 'blocked',
  stepId: 'taste',
  blockerKind: 'findings',
  summary: 'the Taster asks for changes',
  roundsOut: { rounds: 1, open: openFindings.map(stored), more: 0 },
});

/**
 * The events of a batch of `recipe` (steps implement, taste, tidy; taste's findings go back to
 * implement) that is Stuck at taste after its one round back, both findings open.
 */
export const findingsStopEvents = ({
  batchId = 'b1',
  recipe = 'stout',
  at = '2026-10-15T12:00:00.000Z',
}: {
  batchId?: string;
  recipe?: string;
  at?: string;
} = {}): Event[] => {
  const ref = (stepId: string, attempt: number) => ({ batchId, stepId, attempt });
  const worktree = { repo: 'acme/api', path: '/w/taste', branch: 'b', commit: 'a'.repeat(40) };
  const scheduled = (stepId: string, attempt: number, route?: ScheduleRoute): Event =>
    eventBuilders['step.scheduled']({
      ...ref(stepId, attempt),
      deadlineAt: at,
      ...(route === undefined ? {} : { route }),
    });
  const started = (stepId: string, attempt: number, withTree = false): Event =>
    eventBuilders['step.started']({
      at,
      ...ref(stepId, attempt),
      ...(withTree ? { worktree } : {}),
    });
  const implemented = (attempt: number): Event =>
    eventBuilders['step.finished']({
      at,
      ...ref('implement', attempt),
      outcome: { kind: 'succeeded', output: null },
    });
  const tastedBlocked = (attempt: number): Event =>
    eventBuilders['step.finished']({
      at,
      ...ref('taste', attempt),
      outcome: {
        kind: 'failed',
        retryable: false,
        reason: 'blocked (findings): the Taster asks for changes',
      },
      findings: { kept: openFindings.map(stored), more: 0 },
    });
  return [
    eventBuilders['batch.ordered']({ batchId, order: { issue: 100 }, routeBy: at }),
    recipeChosenBy.label({ batchId, recipe, reason: 'label' }),
    scheduled('implement', 1),
    started('implement', 1),
    implemented(1),
    scheduled('taste', 1),
    started('taste', 1, true),
    tastedBlocked(1),
    scheduled('implement', 2, { from: 'taste', why: 'findings' }),
    started('implement', 2),
    implemented(2),
    scheduled('taste', 2),
    started('taste', 2, true),
    tastedBlocked(2),
    eventBuilders['batch.stuck']({
      at,
      batchId,
      reason: findingsStopReason(),
      options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
      remindAt: at,
    }),
  ];
};
