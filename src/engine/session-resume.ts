// Which session a retry or an answered attempt resumes (ADR 0117, ADR 0118): the one of the
// attempt before it, when claude started it and an attempt of it has a worktree to run in again.
// Pure: the driver recreates the worktree and records the start.

import type { CheckoutRef, WorktreeRef } from '../schemas/events.ts';
import type { AttemptRef } from './attempt-key.ts';
import { UNRESUMED_REASON } from './brewer-runner.ts';
import { type Attempt, attemptBefore, type Batch, type Step } from './fold.ts';
import { TESTS_GUARD_REFUSAL } from './guard-refusal.ts';
import { lostToStoppedDriver } from './lost-reason.ts';

/** How attempt `ref` starts when its brewer resumes: in a session it continues, or fresh, and why. */
export type Resumption =
  | {
      kind: 'resume';
      /** The id of the session it continues. */
      session: string;
      /** The attempt that made the worktree the session ran in, and that worktree. */
      from: AttemptRef;
      worktree: WorktreeRef;
    }
  | {
      kind: 'resume';
      session: string;
      /** The attempt that made the checkouts of a Brewery order the session ran in (ADR 0301). */
      from: AttemptRef;
      checkouts: readonly CheckoutRef[];
    }
  | { kind: 'fresh'; why: string };

/**
 * The attempt of `step` that made the worktree session `id` runs in, and that worktree: the one
 * of the attempts with that session id that recorded a worktree. A resumed session keeps its id,
 * and only the attempt that started it had a worktree of its own (ADR 0029).
 */
export function worktreeOf(
  step: Step,
  id: string,
): { attempt: number; worktree: WorktreeRef } | undefined {
  for (const attempt of step.attempts.values()) {
    if (attempt.phase === 'scheduled' || attempt.session?.id !== id) continue;
    const { worktree } = attempt;
    if (worktree !== undefined) return { attempt: attempt.attempt, worktree };
  }
  return undefined;
}

/** The attempt of `step` that made the checkouts session `id` runs in, and those (ADR 0301). */
export function checkoutsOf(
  step: Step,
  id: string,
): { attempt: number; checkouts: readonly CheckoutRef[] } | undefined {
  for (const attempt of step.attempts.values()) {
    if (attempt.phase === 'scheduled' || attempt.session?.id !== id) continue;
    const { checkouts } = attempt;
    if (checkouts !== undefined) return { attempt: attempt.attempt, checkouts };
  }
  return undefined;
}

/** A repository and issue as one key: GitHub reads a repository's name in any case. */
export const heardKey = ({ repo, issue }: { repo: string; issue: number }): string =>
  `${repo.toLowerCase()}#${issue}`;

/**
 * The highest comment id per issue that the attempts of session `id` were told (ADR 0338): a resumed
 * attempt records only what it was told itself, so the mark is over them all.
 */
export function commentsHeardBy(step: Step, id: string): ReadonlyMap<string, number> {
  const heard = new Map<string, number>();
  for (const attempt of step.attempts.values()) {
    if (attempt.phase !== 'finished' || attempt.session?.id !== id) continue;
    for (const mark of attempt.commentsHeard ?? []) {
      const key = heardKey(mark);
      heard.set(key, Math.max(heard.get(key) ?? 0, mark.id));
    }
  }
  return heard;
}

/**
 * The worktree `attempt` of `step` runs or ran in, and the attempt that made it: its own, or for a
 * resumed attempt the one whose session it continues (ADR 0117); none before it started.
 */
export function ranIn(
  step: Step,
  attempt: Attempt,
): { attempt: number; worktree: WorktreeRef } | undefined {
  if (attempt.phase === 'scheduled') return undefined;
  const { worktree, session } = attempt;
  if (worktree !== undefined) return { attempt: attempt.attempt, worktree };
  return session?.resumes === undefined ? undefined : worktreeOf(step, session.id);
}

/**
 * The attempt whose worktree and branch `ref` ran in (ADR 0117, ADR 0478): its own, or for a
 * resumed attempt the one whose session it continues; `ref` itself when `batch` holds no worktree
 * for it.
 */
export function madeBy(batch: Batch | undefined, ref: AttemptRef): AttemptRef {
  const step = batch?.steps.get(ref.stepId);
  const attempt = step?.attempts.get(ref.attempt);
  const ran = step === undefined || attempt === undefined ? undefined : ranIn(step, attempt);
  return { ...ref, attempt: ran?.attempt ?? ref.attempt };
}

/**
 * Whether `ref` of `batch` is the retry of an attempt that ran out of its turns, by the mark on
 * that attempt's outcome: then `ref` resumes its session whatever the brewer's `retryMode`
 * (ADR 0175).
 */
export function afterOverrun(batch: Batch, ref: AttemptRef): boolean {
  const step = batch.steps.get(ref.stepId);
  return step?.attempts.get(ref.attempt)?.retry === true && overranBefore(step, ref.attempt);
}

/**
 * Whether `ref` of `batch` is the retry of an attempt that the supervisor stopped at its deadline
 * or for a hung process: then `ref` resumes its session whatever the brewer's `retryMode`, so a
 * limit never throws the work done away (ADR 0457).
 */
export function afterLimitStop(batch: Batch, ref: AttemptRef): boolean {
  const step = batch.steps.get(ref.stepId);
  const previous = step && attemptBefore(step, ref.attempt);
  return (
    step?.attempts.get(ref.attempt)?.retry === true &&
    previous?.phase === 'started' &&
    previous.limitStopped === true
  );
}

/**
 * Whether `ref` of `batch` is the retry of an attempt lost because its driver stopped: then `ref`
 * resumes its session whatever the brewer's `retryMode`, so a serve restart never throws the work
 * done away (ADR 0529).
 */
export function afterDriverStop(batch: Batch, ref: AttemptRef): boolean {
  const step = batch.steps.get(ref.stepId);
  const previous = step && attemptBefore(step, ref.attempt);
  return (
    step?.attempts.get(ref.attempt)?.retry === true &&
    previous?.phase === 'finished' &&
    lostToStoppedDriver(previous.outcome)
  );
}

/**
 * Whether the finished `attempt` of `step` is the retry of an attempt lost because its driver
 * stopped, and claude could not resume its session: the stop came before claude set the session up,
 * while the repository's setup ran. The loss spent no attempt, so this failure spends none either;
 * the attempt after it starts fresh, as it has no claude report (ADR 0117, ADR 0529).
 */
export function unresumedAfterDriverStop(
  step: Step,
  attempt: Extract<Attempt, { phase: 'finished' }>,
): boolean {
  const { outcome } = attempt;
  const previous = attemptBefore(step, attempt.attempt);
  return (
    outcome.kind === 'failed' &&
    outcome.reason.startsWith(UNRESUMED_REASON) &&
    previous?.phase === 'finished' &&
    lostToStoppedDriver(previous.outcome)
  );
}

/**
 * Whether `ref` of `batch` is the attempt an answer scheduled: then `ref` resumes the session that
 * asked whatever the brewer's `retryMode`, which decides only what a retry after a failure does
 * (ADR 0486).
 */
export function afterAnswer(batch: Batch, ref: AttemptRef): boolean {
  return batch.steps.get(ref.stepId)?.attempts.get(ref.attempt)?.answered === true;
}

/**
 * Whether `ref` of `batch` is the attempt an answer scheduled, or a retry of it, through the
 * retries between: when such an attempt starts a new session, the run that asked is not continued
 * (ADR 0486).
 */
export function followsAnswer(batch: Batch, ref: AttemptRef): boolean {
  return answeredAttemptOf(batch, ref)?.answered === true;
}

/**
 * Whether the answered attempt that `ref` of `batch` is or retries resumed the session that asked
 * (ADR 0505): then a fresh `ref` follows an attempt that ran in the asking run's work and failed,
 * not one that never had it. A resume that found no session never continued the run, so the
 * attempt must also have a session claude started, as `resumeOf` asks.
 */
export function followsResumedAnswer(batch: Batch, ref: AttemptRef): boolean {
  const attempt = answeredAttemptOf(batch, ref);
  return (
    attempt?.answered === true &&
    attempt.phase !== 'scheduled' &&
    attempt.session?.resumes !== undefined &&
    claudeStarted(attempt)
  );
}

/**
 * Whether `attempt` has a session claude started: it finished through its runner's end, which
 * carries claude's report, or the supervisor stopped it at a limit (ADR 0117, ADR 0457), or its
 * driver stopped and its lease ran out with a session recorded (ADR 0529).
 */
const claudeStarted = (attempt: Exclude<Attempt, { phase: 'scheduled' }>): boolean =>
  attempt.phase === 'finished'
    ? attempt.claude !== undefined || lostToStoppedDriver(attempt.outcome)
    : attempt.phase === 'started' && attempt.limitStopped === true;

/** The attempt `ref` of `batch` is, or the first before it that is no retry. */
const answeredAttemptOf = (batch: Batch, ref: AttemptRef): Attempt | undefined => {
  const step = batch.steps.get(ref.stepId);
  let attempt = step?.attempts.get(ref.attempt);
  while (step !== undefined && attempt?.retry === true) {
    attempt = attemptBefore(step, attempt.attempt);
  }
  return attempt;
};

/**
 * Whether `ref` of `batch` resumed the session of an attempt that ran out of its turns, as the
 * status comment says it (ADR 0175).
 */
export function resumedAfterOverrun(batch: Batch, ref: AttemptRef): boolean {
  const step = batch.steps.get(ref.stepId);
  const attempt = step?.attempts.get(ref.attempt);
  if (step === undefined || attempt === undefined || attempt.phase === 'scheduled') return false;
  return attempt.session?.resumes !== undefined && overranBefore(step, ref.attempt);
}

/** Whether the attempt of `step` before attempt `n` ran out of its turns, by its outcome's mark. */
const overranBefore = (step: Step, n: number): boolean => {
  const previous = attemptBefore(step, n);
  return (
    previous?.phase === 'finished' &&
    previous.outcome.kind === 'failed' &&
    previous.outcome.overran === 'turns'
  );
};

/**
 * How attempt `ref` of `batch` starts when its brewer resumes; undefined when it has no session to
 * resume: it is no retry and answers no questions, or the attempt before it ran no session. A
 * route comes after its step succeeded, and that session's branch holds the task tree, which a
 * failure resumed on it would move: so only a retry or an answered attempt resumes, and never one
 * after a success (ADR 0117, ADR 0118). An answered attempt looks past the attempts never started
 * (abandoned when the batch got Stuck, then scheduled again) to the one that asked (ADR 0486).
 */
export function resumeOf(batch: Batch, ref: AttemptRef): Resumption | undefined {
  const step = batch.steps.get(ref.stepId);
  const current = step?.attempts.get(ref.attempt);
  const resumable = current?.retry === true || current?.answered === true;
  if (step === undefined || !resumable) return undefined;
  let previous = attemptBefore(step, ref.attempt);
  while (current?.answered === true && previous?.phase === 'scheduled') {
    previous = attemptBefore(step, previous.attempt);
  }
  if (previous === undefined || previous.phase === 'scheduled') return undefined;
  const { session } = previous;
  if (session === undefined) return undefined;
  const name = `${ref.stepId}#${previous.attempt}`;
  // Only a finish through its runner's end carries claude's report: its process is gone, and
  // claude started the session. A lost or abandoned attempt has none (ADR 0117), but one the
  // supervisor stopped at its deadline or for a hung process was killed, and its session is
  // continued with the work it did (ADR 0457); so is the one whose driver stopped (ADR 0529).
  if (!claudeStarted(previous)) {
    return { kind: 'fresh', why: `${name} has no session claude started` };
  }
  // A retry after a success (Stuck on a divergence, then retried): its commits would move the
  // task tree, which that session's branch holds (ADR 0066, ADR 0117).
  if (previous.phase === 'finished' && previous.outcome.kind === 'succeeded') {
    return { kind: 'fresh', why: `${name} succeeded, and its branch holds the task tree` };
  }
  // A retry after the tests guard refused its attempt comes after the Gauger's round, whose commits
  // the refused session's worktree lacks (ADR 0552).
  if (
    previous.phase === 'finished' &&
    previous.outcome.kind === 'failed' &&
    previous.outcome.reason.startsWith(TESTS_GUARD_REFUSAL)
  ) {
    return { kind: 'fresh', why: `${name} was refused by the tests guard, and the tests moved on` };
  }
  const made = worktreeOf(step, session.id);
  if (made === undefined) {
    // A Brewery order's read-only session ran in checkouts of every repository (ADR 0301).
    const checked = checkoutsOf(step, session.id);
    if (checked === undefined) {
      return { kind: 'fresh', why: `no attempt of session ${session.id} has a worktree` };
    }
    const from = { batchId: ref.batchId, stepId: ref.stepId, attempt: checked.attempt };
    return { kind: 'resume', session: session.id, from, checkouts: checked.checkouts };
  }
  const from = { batchId: ref.batchId, stepId: ref.stepId, attempt: made.attempt };
  return { kind: 'resume', session: session.id, from, worktree: made.worktree };
}
