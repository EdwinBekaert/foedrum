// The events of attempts that carry a commit, for tests of the step after a round (ADR 0514): an
// attempt started in a worktree at a commit, and finished on a branch tip, with a check's readings
// when it is a check step. Batch `b1`.

import { join } from 'node:path';
import { TESTS_GUARD_REFUSAL } from '../../src/engine/guard-refusal.ts';
import type { Event, OpenFinding, ScheduleRoute } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import { eventBuilders } from './events.ts';

const DEADLINE = '2026-10-15T13:00:00.000Z';

export const roundRef = (stepId: string, attempt: number) => ({ batchId: 'b1', stepId, attempt });

/** The attempt of `stepId` scheduled, under `route` when given. */
export const scheduledAttempt = (stepId: string, attempt: number, route?: ScheduleRoute): Event =>
  eventBuilders['step.scheduled']({
    ...roundRef(stepId, attempt),
    deadlineAt: DEADLINE,
    ...(route === undefined ? {} : { route }),
  });

/** An attempt that started in a worktree at `commit`. */
export const startedAttempt = (stepId: string, attempt: number, commit: string): Event =>
  eventBuilders['step.started']({
    ...roundRef(stepId, attempt),
    worktree: {
      repo: 'acme/api',
      path: join('/work', `${stepId}-${attempt}`),
      branch: `foedrum/b1/${stepId}-${attempt}`,
      commit,
    },
  });

/** The attempt of `stepId` scheduled again because the attempt before it failed (ADR 0117). */
export const retriedAttempt = (stepId: string, attempt: number): Event =>
  eventBuilders['step.scheduled']({
    ...roundRef(stepId, attempt),
    deadlineAt: DEADLINE,
    retry: true,
  });

/**
 * An attempt that started in session `session`: in a worktree at `commit` when it made one, or,
 * with no `commit`, resuming that session in the worktree of the attempt it continues, with none of
 * its own (ADR 0029).
 */
export const startedInSession = (
  stepId: string,
  attempt: number,
  session: string,
  commit?: string,
): Event =>
  eventBuilders['step.started']({
    ...roundRef(stepId, attempt),
    session: {
      id: session,
      worktree: join('/work', `${stepId}-${session}`),
      ...(commit === undefined ? { resumes: session } : {}),
    },
    ...(commit === undefined
      ? {}
      : {
          worktree: {
            repo: 'acme/api',
            path: join('/work', `${stepId}-${session}`),
            branch: `foedrum/b1/${stepId}-${session}`,
            commit,
          },
        }),
  });

/** A brewer's attempt that failed in a way a retry may answer. */
export const failedBrewerAttempt = (stepId: string, attempt: number): Event =>
  eventBuilders['step.finished']({
    ...roundRef(stepId, attempt),
    outcome: { kind: 'failed', retryable: true, reason: 'ran out of turns' },
  });

/** The end of an attempt the tests guard refused: a failed end its retry may answer (ADR 0528). */
export const guardRefusedOutcome = {
  kind: 'failed',
  retryable: true,
  reason: `${TESTS_GUARD_REFUSAL}the attempt changed or removed a line of the tests of step gauge, test/add.test.mjs: assert.ok(true);`,
} as const;

/** The attempt of `stepId` that ended as the tests guard refused it. */
export const guardRefusedAttempt = (stepId: string, attempt: number): Event =>
  eventBuilders['step.finished']({ ...roundRef(stepId, attempt), outcome: guardRefusedOutcome });

const passingReading = {
  result: 'exited',
  check: 'test',
  command: 'npm test',
  durationMs: 1000,
  exitCode: 0,
  tail: '',
} as const;

/** An attempt that succeeded, on the branch tip `tip` when it is a brewer's, with readings when a check's. */
export const succeededAttempt = (
  stepId: string,
  attempt: number,
  tip?: string,
  readings = false,
): Event =>
  eventBuilders['step.finished']({
    ...roundRef(stepId, attempt),
    outcome: { kind: 'succeeded', output: null },
    ...(tip === undefined ? {} : { tip }),
    ...(readings ? { readings: [passingReading] } : {}),
  });

/** A brewer's attempt that succeeded on the branch tip `tip` with `output`, its out doc's frontmatter. */
export const succeededWithOutput = (
  stepId: string,
  attempt: number,
  tip: string,
  output: Extract<StepOutcome, { kind: 'succeeded' }>['output'],
): Event =>
  eventBuilders['step.finished']({
    ...roundRef(stepId, attempt),
    outcome: { kind: 'succeeded', output },
    tip,
  });

/** A check attempt whose test line failed. */
export const failedCheckAttempt = (stepId: string, attempt: number): Event =>
  eventBuilders['step.finished']({
    ...roundRef(stepId, attempt),
    outcome: { kind: 'failed', retryable: false, reason: 'tests fail' },
    readings: [{ ...passingReading, exitCode: 1 }],
  });

/**
 * An attempt the tests-unchanged guard refused: a retryable failure whose reason starts as the guard
 * writes it (ADR 0358), the end that hands the round over to the Gauger along a `failed` route.
 */
export const refusedByGuardAttempt = (stepId: string, attempt: number): Event =>
  eventBuilders['step.finished']({
    ...roundRef(stepId, attempt),
    outcome: {
      kind: 'failed',
      retryable: true,
      reason:
        'the guard testsUnchanged: the attempt changed or removed a line of the tests of step gauge, test/add.test.mjs: assert.equal(add(1, 2), 3);',
    },
  });

/** A Taster's attempt that ended blocked with findings, recorded as `step.finished` keeps them when given. */
export const foundFindingsAttempt = (
  stepId: string,
  attempt: number,
  findings?: readonly OpenFinding[],
): Event =>
  eventBuilders['step.finished']({
    ...roundRef(stepId, attempt),
    outcome: {
      kind: 'failed',
      retryable: false,
      reason: 'blocked (findings): a poll has no deadline',
    },
    ...(findings === undefined ? {} : { findings: { kept: [...findings], more: 0 } }),
  });

/** The batch Stuck at `stepId`, whose findings stop lists `open`, numbered from 1 (ADR 0469). */
export const stuckOnFindings = (stepId: string, open: readonly OpenFinding[]): Event =>
  eventBuilders['batch.stuck']({
    reason: {
      kind: 'blocked',
      stepId,
      blockerKind: 'findings',
      summary: 'the Taster asks for changes',
      roundsOut: { rounds: 1, open: [...open], more: 0 },
    },
    options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
    remindAt: DEADLINE,
  });

/**
 * A person's answer to a findings stop that fixes the findings numbered `fix`, of which `gauger`
 * are about a test file the batch's Gauger committed and go to its round first (ADR 0506).
 */
export const answeredFindings = (
  fix: readonly number[],
  ignore: readonly number[],
  gauger?: readonly number[],
): Event =>
  eventBuilders['batch.resumed']({
    by: 'octocat',
    via: 'comment',
    action: 'answer',
    findings: {
      fix: [...fix],
      ignore: [...ignore],
      ...(gauger === undefined ? {} : { gauger: [...gauger] }),
    },
  });
