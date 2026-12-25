// The log of a guest tasting of a Dependabot bump whose system run a person skipped, up to the
// brief a person answered post, which is due.

import type { Ending } from '../../src/engine/decide.ts';
import type { Event, GravityReading, Surface } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from './events.ts';
import { claimOrigin } from './pull-request-claim.ts';

/** The batch of the pull request 12 of acme/web. */
export const SKIPPED_BATCH = 'web-12';
const batchId = SKIPPED_BATCH;
const startedAt = '2026-12-19T11:00:00.000Z';

type Output = Extract<Ending, { kind: 'succeeded' }>['output'];
const done: Output = { status: 'done', summary: 'Done', assumptions: [] };
const ref = (stepId: string) => ({ batchId, stepId, attempt: 1 }) as const;

const exited = (check: string, tail = ''): GravityReading =>
  ({
    result: 'exited',
    durationMs: 5,
    check,
    command: `npm run ${check}`,
    exitCode: 0,
    tail,
  }) as GravityReading;

const checksRan = (buildTail: string, recipe: string): Event[] => [
  eventBuilders['batch.ordered']({
    batchId,
    order: { issue: 12, repo: 'acme/web' },
    routeBy: '2026-12-31T00:00:00.000Z',
    claimedPullRequest: claimOrigin(),
  }),
  recipeChosenBy.label({ batchId, recipe, reason: 'label' }),
  eventBuilders['step.scheduled'](ref('checks')),
  eventBuilders['step.started']({ ...ref('checks'), at: startedAt }),
  eventBuilders['step.finished']({
    ...ref('checks'),
    outcome: { kind: 'succeeded', output: done },
    readings: ['build', 'typecheck', 'lint', 'format', 'test'].map((name) =>
      exited(name, name === 'build' ? buildTail : ''),
    ),
  }),
];

/**
 * A bump whose run step failed at its first attempt and was skipped by `skipper`, from `via`, a
 * person's terminal unless said, and whose brief a person answered post. Its steps are those of
 * `recipe`.
 */
export const skippedRun = (
  skipper: string,
  buildTail = '',
  recipe = 'guest',
  via: Surface = 'terminal',
): Event[] => [
  ...checksRan(buildTail, recipe),
  eventBuilders['step.scheduled'](ref('run')),
  eventBuilders['step.started']({ ...ref('run'), at: startedAt }),
  eventBuilders['step.finished']({
    ...ref('run'),
    outcome: { kind: 'failed', retryable: false, reason: 'the environment is not safe to run in' },
  }),
  eventBuilders['batch.stuck']({
    batchId,
    reason: {
      kind: 'blocked',
      stepId: 'run',
      blockerKind: 'environment',
      summary: 'the environment is not safe to run in',
    },
    options: ['retry', 'skip', 'cancel'],
    remindAt: '2026-12-21T12:00:00.000Z',
    at: startedAt,
  }),
  eventBuilders['batch.resumed']({ batchId, by: skipper, via, action: 'skip' }),
  eventBuilders['step.skipped']({ batchId, stepId: 'taste', when: 'dependabot' }),
  eventBuilders['step.scheduled'](ref('taste')),
  eventBuilders['step.started']({ ...ref('taste'), at: startedAt }),
  eventBuilders['step.finished']({
    ...ref('taste'),
    outcome: { kind: 'succeeded', output: done },
  }),
  eventBuilders['batch.stuck']({
    batchId,
    reason: { kind: 'guest_brief', stepId: 'taste' },
    options: ['answer', 'cancel'],
    remindAt: '2026-12-21T12:00:00.000Z',
    at: startedAt,
  }),
  eventBuilders['batch.resumed']({ batchId, by: 'ada', via: 'terminal', action: 'answer' }),
  eventBuilders['batch.on_tap']({ batchId, pullRequests: [] }),
];
