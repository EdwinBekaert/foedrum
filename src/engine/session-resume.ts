// Which session a retry or an answered attempt resumes: the one of the attempt before it, when
// claude started it and an attempt of it has a worktree to run in again
// (docs/design/recipes/how-a-brewer-runs.md). Pure: the driver recreates the worktree.

import type { CheckoutRef, HeardComments, Usage, WorktreeRef } from '../schemas/events.ts';
import type { StepOutcome } from '../schemas/step-outcome.ts';
import type { AttemptRef } from './attempt-key.ts';
import { type Attempt, attemptBefore, type Batch, type Step } from './fold.ts';
import { refusedByGuard } from './guard-refusal.ts';
import { lostToStoppedDriver } from './lost-reason.ts';
import { ranIn, worktreeOf } from './ran-in.ts';
import { addUsage } from './usage.ts';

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
      /** The attempt that made the checkouts of a Brewery order the session ran in. */
      from: AttemptRef;
      checkouts: readonly CheckoutRef[];
    }
  | { kind: 'fresh'; why: string };

/** Whether `attempt` never ran because GitHub could not be reached. */
export const lackedGitHub = (attempt: Attempt | undefined): boolean =>
  attempt?.phase === 'finished' &&
  attempt.outcome.kind === 'failed' &&
  attempt.outcome.unreachable === true;

/**
 * Whether `attempt` never ran: GitHub could not be reached, or no agent of its backup chain could
 * serve.
 */
export const unreached = (attempt: Attempt | undefined): boolean =>
  lackedGitHub(attempt) || (attempt?.phase === 'finished' && attempt.unserved === true);

/**
 * Whether `attempt` did no work its retry could go on with: it never ran, or it moved on to a
 * backup before claude opened its session, as when its key was refused at the start.
 */
const openedNothing = (attempt: Attempt): boolean =>
  unreached(attempt) ||
  (attempt.phase === 'finished' && attempt.movedOn === true && !claudeStarted(attempt));

/**
 * The attempt that attempt `n` of `step` starts as: `n` itself, or, for the retry of an attempt
 * that opened no session, the first of the attempts in a row that opened none: what `n` resumes and
 * is told is what that one would have.
 */
export const startsAs = (step: Step | undefined, n: number): number => {
  let start = n;
  while (step?.attempts.get(start)?.retry === true) {
    const before = attemptBefore(step, start);
    if (before === undefined || !openedNothing(before)) break;
    start = before.attempt;
  }
  return start;
};

/** The attempt that attempt `n` of `step` retries, as `startsAs` has it; none when it is no retry. */
export const retriedBy = (step: Step | undefined, n: number): Attempt | undefined => {
  const start = startsAs(step, n);
  return step?.attempts.get(start)?.retry === true ? attemptBefore(step, start) : undefined;
};

/**
 * The folder the latest session of `step` before attempt `n` ran in, when its attempt was lost with
 * its driver: what that session wrote and no end recorded is still there.
 */
export const lostSessionFolder = (step: Step, n: number): string | undefined => {
  // Past the attempts between that opened none, as one that waited for a session.
  const ran = [...step.attempts.values()].findLast(
    (each) => each.attempt < n && each.phase !== 'scheduled' && each.session !== undefined,
  );
  return ran?.phase === 'finished' && lostToStoppedDriver(ran.outcome)
    ? ran.session?.worktree
    : undefined;
};

/** The attempt of `step` that made the checkouts session `id` runs in, and those. */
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

/** The base commits recorded as read by the attempt of `step` that began session `id`. */
export function mapsReadIn(
  step: Step,
  id: string,
): readonly { repo: string; commit: string }[] | undefined {
  for (const attempt of step.attempts.values()) {
    if (attempt.phase === 'scheduled' || attempt.session?.id !== id) continue;
    const maps = attempt.read?.maps;
    if (maps !== undefined) return maps;
  }
  return undefined;
}

/** A repository and issue as one key: GitHub reads a repository's name in any case. */
export const heardKey = ({ repo, issue }: { repo: string; issue: number }): string =>
  `${repo.toLowerCase()}#${issue}`;

/** The highest comment id per issue among `marks`. */
export function highestHeard(marks: readonly HeardComments[]): ReadonlyMap<string, number> {
  const heard = new Map<string, number>();
  for (const mark of marks) {
    const key = heardKey(mark);
    heard.set(key, Math.max(heard.get(key) ?? 0, mark.id));
  }
  return heard;
}

/**
 * The highest comment id per issue that the attempts of session `id` were told: a resumed
 * attempt records only what it was told itself, so the mark is over them all. One that opened
 * nothing is left out: its prompt never reached the session.
 */
export function commentsHeardBy(step: Step, id: string): ReadonlyMap<string, number> {
  return highestHeard(
    [...step.attempts.values()].flatMap((attempt) =>
      attempt.phase === 'finished' && attempt.session?.id === id && !openedNothing(attempt)
        ? (attempt.commentsHeard ?? [])
        : [],
    ),
  );
}

/**
 * The tokens the finished attempts of session `id` recorded, each once: a resumed run's own
 * record holds only what it added; none when no attempt of the session recorded any.
 */
export function usageRecordedOn(step: Step, id: string): Usage | undefined {
  const recorded = [...step.attempts.values()].flatMap((attempt) =>
    attempt.phase === 'finished' && attempt.session?.id === id && attempt.usage !== undefined
      ? [attempt.usage]
      : [],
  );
  return recorded.length === 0 ? undefined : recorded.reduce(addUsage);
}

/**
 * The comment marks that the finished attempt `ref` of `batch` read, for a prove attempt that runs
 * it again: its own, and for a resumed attempt those of the attempts of its session up to it, never
 * a later one's; none for an attempt that has not finished.
 */
export function commentsReadBy(batch: Batch, ref: AttemptRef): readonly HeardComments[] {
  const step = batch.steps.get(ref.stepId);
  const ran = step?.attempts.get(ref.attempt);
  if (step === undefined || ran?.phase !== 'finished') return [];
  const id = ran.session?.id;
  return [...step.attempts.values()].flatMap((each) =>
    each.phase === 'finished' &&
    each.attempt <= ref.attempt &&
    (each === ran || (id !== undefined && each.session?.id === id))
      ? (each.commentsHeard ?? [])
      : [],
  );
}

/**
 * When the supervisor stopped the attempt that began the session the finished attempt `ref` of
 * `batch` resumes, ms since the epoch: it recorded no comment mark, so each comment made by then
 * counts as read; undefined when it finished, or `ref` began its own session.
 */
export function commentsReadBefore(batch: Batch, ref: AttemptRef): number | undefined {
  const began = batch.steps.get(ref.stepId)?.attempts.get(startedBy(batch, ref).attempt);
  return began?.phase === 'started' && began.limitStopped === true
    ? Date.parse(began.startedAt)
    : undefined;
}

/**
 * The attempt that started the session the finished attempt `ref` of `batch` resumes, by the
 * worktree or, for a Brewery order, the checkouts it made; `ref` itself when it resumes none or
 * `batch` holds none for it.
 */
export function startedBy(batch: Batch | undefined, ref: AttemptRef): AttemptRef {
  const step = batch?.steps.get(ref.stepId);
  const ran = step?.attempts.get(ref.attempt);
  // A resumed session goes on under the id it resumes.
  const resumed = ran?.phase === 'finished' ? ran.session?.resumes : undefined;
  if (step === undefined || resumed === undefined) return ref;
  // A session that took over a worktree began in a later attempt than the one that made it.
  const took = [...step.attempts.values()].find(
    (each) =>
      each.phase !== 'scheduled' &&
      each.session?.id === resumed &&
      each.session.workingCopyOf !== undefined,
  );
  const started = took ?? worktreeOf(step, resumed) ?? checkoutsOf(step, resumed);
  return { ...ref, attempt: started?.attempt ?? ref.attempt };
}

/**
 * The attempt whose worktree and branch `ref` ran in: its own, or for a resumed attempt the one
 * whose session it continues; `ref` itself when `batch` holds no worktree for it.
 */
export function madeBy(batch: Batch | undefined, ref: AttemptRef): AttemptRef {
  const step = batch?.steps.get(ref.stepId);
  const attempt = step?.attempts.get(ref.attempt);
  const ran = step === undefined || attempt === undefined ? undefined : ranIn(step, attempt);
  return { ...ref, attempt: ran?.attempt ?? ref.attempt };
}

/**
 * Whether `ref` of `batch` is the retry of an attempt that ran out of its turns, by the mark on
 * that attempt's outcome: then `ref` resumes its session whatever the brewer's `retryMode`.
 */
export function afterOverrun(batch: Batch, ref: AttemptRef): boolean {
  const step = batch.steps.get(ref.stepId);
  return (
    step?.attempts.get(startsAs(step, ref.attempt))?.retry === true &&
    overranBefore(step, ref.attempt)
  );
}

/**
 * Whether `ref` of `batch` is the retry of an attempt that the supervisor stopped at its deadline
 * or for a hung process: then `ref` resumes its session whatever the brewer's `retryMode`, so a
 * limit never throws the work done away.
 */
export function afterLimitStop(batch: Batch, ref: AttemptRef): boolean {
  const previous = retriedBy(batch.steps.get(ref.stepId), ref.attempt);
  return previous?.phase === 'started' && previous.limitStopped === true;
}

/**
 * Whether `ref` of `batch` is the retry of an attempt lost because its driver stopped: then `ref`
 * resumes its session whatever the brewer's `retryMode`, so a serve restart never throws the work
 * done away.
 */
export function afterDriverStop(batch: Batch, ref: AttemptRef): boolean {
  const previous = retriedBy(batch.steps.get(ref.stepId), ref.attempt);
  return previous?.phase === 'finished' && lostToStoppedDriver(previous.outcome);
}

/**
 * Whether `ref` of `batch` is the retry of an attempt that moved on to a backup: then `ref` resumes
 * its session whatever the brewer's `retryMode`, so the limit or the refused key throws no work away.
 */
export function afterMove(batch: Batch, ref: AttemptRef): boolean {
  const previous = retriedBy(batch.steps.get(ref.stepId), ref.attempt);
  return previous?.phase === 'finished' && previous.movedOn === true;
}

/**
 * The agents of the attempts that moved on right before attempt `n` of `step` and ended within
 * `withinMs` of `now`: a limit can be met on a model the step does not ask for, so what is
 * remembered alone may not keep the step off such an agent, and each move costs no try. A resume
 * another agent lost and a try that reached no GitHub cost none either, so the moves before them
 * still count; an attempt no agent could serve ends them, so a person's retry asks each agent again.
 */
export function agentsJustMet(
  step: Step | undefined,
  n: number,
  now: Date,
  withinMs: number,
): Set<string> {
  const met = new Set<string>();
  let before = step && attemptBefore(step, n);
  while (step && before?.phase === 'finished') {
    if (before.movedOn === true) {
      const agent = before.session?.agent;
      if (agent !== undefined && now.getTime() - Date.parse(before.finishedAt) < withinMs) {
        met.add(agent);
      }
    } else if (!lackedGitHub(before) && !unresumedOnAnotherAgent(step, before)) break;
    before = attemptBefore(step, before.attempt);
  }
  return met;
}

/**
 * The agents under whose login the session that `attempt` of `step` resumes may be; none when it
 * resumes none. A start is recorded before claude runs, so a resume that never reached claude is
 * left out, and one that was cut off, which may have, keeps the login before it too.
 */
function sessionLogins(step: Step, attempt: Exclude<Attempt, { phase: 'scheduled' }>): string[] {
  const id = attempt.session?.resumes;
  const logins: string[] = [];
  if (id === undefined) return logins;
  for (const each of [...step.attempts.values()].reverse()) {
    if (each.attempt >= attempt.attempt || each.phase === 'scheduled') continue;
    if (each.session?.id !== id) continue;
    const began = each.session.resumes === undefined;
    if (!began && !claudeStarted(each)) continue;
    logins.push(each.session.agent);
    // Claude reported this run, so the session was under its login then.
    if (each.phase === 'finished' && each.claude !== undefined) break;
  }
  return logins;
}

/**
 * Whether resuming in `attempt` of `step` may change the session's login, and only from agents of
 * `chain`: naming a backup consents to no other.
 */
export function switchesLogin(
  step: Step,
  attempt: Exclude<Attempt, { phase: 'scheduled' }>,
  chain: readonly string[],
): boolean {
  const logins = sessionLogins(step, attempt);
  return (
    logins.some((login) => login !== attempt.session?.agent) &&
    logins.every((login) => chain.includes(login))
  );
}

/** Whether `outcome` is that of a resume that found no session. */
const lostItsSession = (outcome: StepOutcome): boolean =>
  outcome.kind === 'failed' && outcome.lostSession === true;

/**
 * Whether the finished `attempt` of `step` could not resume the session on another agent than one
 * it may have run on: the move to that agent spends no attempt, and the next one starts fresh there.
 */
export function unresumedOnAnotherAgent(
  step: Step,
  attempt: Extract<Attempt, { phase: 'finished' }>,
): boolean {
  if (!lostItsSession(attempt.outcome)) return false;
  return sessionLogins(step, attempt).some((login) => login !== attempt.session?.agent);
}

// How `settleAttempt` words a missing or an invalid out doc, from the start of the reason only: a
// failure that quotes those words later is another failure.
const REFUSED_OUT_DOC = /^the out doc .+ (?:is missing$|is invalid: )/;

/**
 * Whether `outcome` is a session's end whose out doc was missing or invalid: the session ran and
 * its work is in its worktree, though no claude report says so, as an interactive session has none.
 */
const refusedOutDoc = (outcome: StepOutcome): boolean =>
  outcome.kind === 'failed' && REFUSED_OUT_DOC.test(outcome.reason);

/**
 * Whether `ref` of `batch` is the retry of an interactive attempt whose out doc was refused, judged
 * by the attempt right before it: then `ref` resumes that session whatever the brewer's `retryMode`,
 * so what the engineer settled in it is kept.
 */
export function afterRefusedOutDoc(batch: Batch | undefined, ref: AttemptRef): boolean {
  const previous = retriedBy(batch?.steps.get(ref.stepId), ref.attempt);
  return previous?.phase === 'finished' && refusedOutDoc(previous.outcome);
}

/**
 * Whether the finished `attempt` of `step` is the retry of an attempt lost because its driver
 * stopped, and whose session is lost: the stop came before the agent set the session up, while the
 * repository's setup ran. The loss spent no attempt, so this failure spends none either; the
 * attempt after it starts fresh, as it has no program report.
 */
export function unresumedAfterDriverStop(
  step: Step,
  attempt: Extract<Attempt, { phase: 'finished' }>,
): boolean {
  const previous = attemptBefore(step, startsAs(step, attempt.attempt));
  return (
    lostItsSession(attempt.outcome) &&
    previous?.phase === 'finished' &&
    lostToStoppedDriver(previous.outcome)
  );
}

/**
 * Whether `ref` of `batch` is the attempt an answer scheduled: then `ref` resumes the session that
 * asked whatever the brewer's `retryMode`, which decides only what a retry after a failure does.
 */
export function afterAnswer(batch: Batch, ref: AttemptRef): boolean {
  const step = batch.steps.get(ref.stepId);
  return step?.attempts.get(startsAs(step, ref.attempt))?.answered === true;
}

/**
 * Whether `ref` of `batch` is the attempt an answer scheduled, or a retry of it, through the
 * retries between: when such an attempt starts a new session, the run that asked is not continued.
 */
export function followsAnswer(batch: Batch, ref: AttemptRef): boolean {
  return answeredAttemptOf(batch, ref)?.answered === true;
}

/**
 * Whether the answered attempt that `ref` of `batch` is or retries resumed the session that asked:
 * then a fresh `ref` follows an attempt that ran in the asking run's work and failed,
 * not one that never had it. A resume that found no session never continued the run, so the
 * attempt must also have a session claude started, as `resumeOf` asks.
 */
export function followsResumedAnswer(batch: Batch, ref: AttemptRef): boolean {
  if (answeredAttemptOf(batch, ref)?.answered !== true) return false;
  const step = batch.steps.get(ref.stepId);
  // A try that opened no session is passed over: the first after it, in its place, is judged.
  let ran = step?.attempts.get(ref.attempt);
  let attempt = ran;
  while (step !== undefined && attempt?.retry === true) {
    attempt = attemptBefore(step, attempt.attempt);
    if (attempt !== undefined && !openedNothing(attempt)) ran = attempt;
  }
  return ran?.phase !== 'scheduled' && ran?.session?.resumes !== undefined && claudeStarted(ran);
}

/**
 * Whether `attempt` has a session claude started: it finished through its runner's end, which
 * carries the program's report, or the supervisor stopped it at a limit, or its driver stopped and its
 * lease ran out with a session recorded, or its out doc was refused after the session ended.
 */
const claudeStarted = (attempt: Exclude<Attempt, { phase: 'scheduled' }>): boolean =>
  attempt.phase === 'finished'
    ? attempt.claude !== undefined ||
      lostToStoppedDriver(attempt.outcome) ||
      refusedOutDoc(attempt.outcome)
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
 * status comment says it.
 */
export function resumedAfterOverrun(batch: Batch, ref: AttemptRef): boolean {
  const step = batch.steps.get(ref.stepId);
  const attempt = step?.attempts.get(ref.attempt);
  if (step === undefined || attempt === undefined || attempt.phase === 'scheduled') return false;
  return attempt.session?.resumes !== undefined && overranBefore(step, ref.attempt);
}

/** Whether the attempt of `step` before attempt `n` ran out of its turns, by its outcome's mark. */
const overranBefore = (step: Step, n: number): boolean => {
  const previous = attemptBefore(step, startsAs(step, n));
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
 * after a success. An answered attempt looks past the attempts never started (abandoned when the
 * batch got Stuck, then scheduled again) to the one that asked.
 */
export function resumeOf(batch: Batch, ref: AttemptRef): Resumption | undefined {
  const step = batch.steps.get(ref.stepId);
  const start = startsAs(step, ref.attempt);
  const current = step?.attempts.get(start);
  const resumable = current?.retry === true || current?.answered === true;
  if (step === undefined || !resumable) return undefined;
  let previous = attemptBefore(step, start);
  while (current?.answered === true && previous?.phase === 'scheduled') {
    previous = attemptBefore(step, previous.attempt);
  }
  if (previous === undefined || previous.phase === 'scheduled') return undefined;
  const { session } = previous;
  if (session === undefined) return undefined;
  const name = `${ref.stepId}#${previous.attempt}`;
  // Its agent picks its own id, and the attempt ended before it gave one.
  if (session.id === undefined) return { kind: 'fresh', why: `${name} recorded no session id` };
  // A lost or abandoned attempt has no session claude started, unless the supervisor stopped it at
  // a limit or its driver stopped: then its session is continued with the work it did.
  if (!claudeStarted(previous)) {
    return { kind: 'fresh', why: `${name} has no session claude started` };
  }
  if (previous.phase === 'finished' && lostItsSession(previous.outcome)) {
    return { kind: 'fresh', why: `${name} could not resume its session` };
  }
  // A retry after a success (Stuck on a divergence, then retried): its commits would move the
  // task tree, which that session's branch holds.
  if (previous.phase === 'finished' && previous.outcome.kind === 'succeeded') {
    return { kind: 'fresh', why: `${name} succeeded, and its branch holds the task tree` };
  }
  // A retry after the tests guard refused its attempt comes after the Gauger's round, whose commits
  // the refused session's worktree lacks.
  if (previous.phase === 'finished' && refusedByGuard(previous.outcome)) {
    return { kind: 'fresh', why: `${name} was refused by the tests guard, and the tests moved on` };
  }
  const made = worktreeOf(step, session.id);
  if (made === undefined) {
    // A Brewery order's read-only session ran in checkouts of every repository.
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
