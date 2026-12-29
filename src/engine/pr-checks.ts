// The checks GitHub runs on an open pull request's head: each intake pass reads the head of every
// open pull request a batch on tap opened or claimed, and every check on it, and records when it
// began to wait for them and, once they have all finished, how each one finished.
// There is no deadline: the engine waits as long as they run, and the status comment says so for a
// pull request the batch opened. A record of one with failed checks keeps the end of each failed
// Actions job's log (docs/design/intake/open-pull-requests.md).

import {
  type CheckConclusion,
  type CheckLog,
  type HeadCheck,
  LOG_EMPTY,
  LOG_NOT_KEPT,
  MAX_HEAD_CHECKS,
  MOST_FAILED_CHECKS,
  pullRequestOf,
} from '../schemas/events.ts';
import { batchesOf } from './bump-orders.ts';
import type { CommandLog } from './command-log.ts';
import type { RecordedEvent } from './decide.ts';
import { type Batch, type State, sameHeadChecks } from './fold.ts';
import { openedPullRequest, openOf, pushedByBatch } from './pull-request.ts';
import { claimedPullRequestUrl } from './pull-request-claims.ts';

/**
 * A check on a pull request's head as the code host has it now; no `conclusion` while it runs;
 * `job`: the id of the GitHub Actions job it is, whose log the reader can read.
 */
export type ReadCheck = Omit<HeadCheck, 'conclusion' | 'log'> & {
  conclusion?: CheckConclusion;
  job?: number;
};

/** A step of an Actions job as the code host lists it: its name, and how it ended once it has. */
export interface JobStep {
  name: string;
  conclusion?: CheckConclusion;
}

/** What the pass reads of an open pull request's checks; GitHub's is `githubCheckReader`. */
export interface PullRequestCheckReader {
  /** The full sha of the commit the pull request at `url` heads now. */
  head(url: string, signal?: AbortSignal): Promise<string>;
  /** Every check on `head` in the repository of the pull request at `url`, page after page. */
  checks(url: string, head: string, signal?: AbortSignal): Promise<readonly ReadCheck[]>;
  /**
   * The log of the Actions job `job` in the repository of the pull request at `url`: its
   * excerpt, or why it could not be read; it throws only for a read to try on a later pass.
   */
  log(url: string, job: number, signal?: AbortSignal): Promise<CheckLog>;
  /**
   * The steps of the Actions job `job` in the repository of the pull request at `url`, in the order
   * they run; undefined when the code host has none to give (no such job, a refused read); it throws
   * only for a read to try on a later pass. A reader without it names no step, so no job reads as
   * failed before the tests.
   */
  steps?(url: string, job: number, signal?: AbortSignal): Promise<readonly JobStep[] | undefined>;
}

export interface CheckReadOptions {
  log: CommandLog;
  reader: PullRequestCheckReader;
  clock: () => Date;
  /** What it could not do: a head or checks it could not read, a refused record. */
  failed: (what: string, error: unknown) => void;
  /**
   * The name of the CI step of `repo` that runs its tests, when the repository names one: a failed
   * job whose first failed step comes before it never ran the tests. None by default.
   */
  testStep?: (repo: string) => string | undefined;
  /**
   * Keep reading the checks of the pull request the ledger opened once someone else pushed to it,
   * for a verdict on their head. None of its log text is read. Off by default.
   */
  followsHandPushes?: boolean;
  /**
   * Whether the pull request `url` still waits for a verdict: its checks are followed past
   * someone else's push also then, so that turning `followsHandPushes` off never leaves it waiting
   * on checks read before.
   */
  waitsForVerdict?: (state: State, batch: Batch, url: string) => boolean;
  /**
   * Whether a draft a wait made of the batch's pull request is still to be undone: its checks are
   * followed past someone else's push also then. Passed in, since the module that knows it loads
   * this one.
   */
  waitDraftOwed?: (state: State, batchId: string) => boolean;
  /**
   * Merges a head someone else pushed, whose checks are followed, with its base
   * (`checkHandHead`): before any record of its checks, so none reads ready ahead of a conflict.
   */
  mergeHandHead?: (of: { batch: Batch; pullRequest: string; head: string }) => Promise<void>;
}

/** Whether a check that finished with `conclusion` passed. */
export const checkPassed = (conclusion: CheckConclusion): boolean => {
  switch (conclusion) {
    case 'success':
    case 'neutral':
    case 'skipped':
      return true;
    case 'failure':
    case 'cancelled':
    case 'timed_out':
    case 'action_required':
    case 'stale':
    case 'startup_failure':
    case 'error':
    case 'unknown':
      return false;
    default: {
      const unhandled: never = conclusion;
      throw new Error(`Unhandled conclusion ${JSON.stringify(unhandled)}`);
    }
  }
};

/**
 * Whether a failed `check` never ran the tests: GitHub gave its job no runner, or cancelled it before
 * it had a log: none recorded, GitHub kept none, or it came back empty. A cancelled job
 * with a log excerpt started, and a time limit cancels a job that ran its tests the same way, so it
 * counts a round with its log, as does one whose log may exist but was not read (a refused login,
 * an expired log, a failed read, the pass's minute up). `logRead` is whether the record read this
 * check's log at all: only the first `MOST_FAILED_CHECKS` failed jobs have theirs read,
 * so a later one has no log because it was not read, not because it never started. Every other
 * failed conclusion ran the tests or says nothing of it. A job whose first failed step came before
 * the repository's named test step (`beforeTests`) never ran them either.
 */
export const neverRan = (
  { conclusion, log, beforeTests }: Pick<HeadCheck, 'conclusion' | 'log' | 'beforeTests'>,
  logRead: boolean,
): boolean =>
  beforeTests === true ||
  conclusion === 'startup_failure' ||
  (conclusion === 'cancelled' &&
    (log === undefined
      ? logRead
      : 'unread' in log && (log.unread === LOG_NOT_KEPT || log.unread === LOG_EMPTY)));

/** The checks a record keeps: the failed first, then the rest, each in the order read. */
const kept = <T extends HeadCheck>(checks: readonly T[]): { checks: T[]; more?: number } => {
  const failed = checks.filter(({ conclusion }) => !checkPassed(conclusion));
  const passed = checks.filter(({ conclusion }) => checkPassed(conclusion));
  const more = checks.length - MAX_HEAD_CHECKS;
  return {
    checks: [...failed, ...passed].slice(0, MAX_HEAD_CHECKS),
    ...(more > 0 ? { more } : {}),
  };
};

/** A finished check as read, with the job whose log a record may keep. */
type FinishedCheck = HeadCheck & { job?: number };

/**
 * How long the log reads of one pass may take, all its records together: well inside its deadline,
 * so a record with slow logs is written all the same and the next pass skips it as unchanged.
 */
const LOG_READS_MS = 60_000;

/** Why a failed job's log was not read once the pass's time for logs was up. */
const LATE = 'it was not read within the minute a pass gives job logs';

/** Whether the first failed step of a job comes before its step named `testStep`. */
const failedBefore = (steps: readonly JobStep[], testStep: string): boolean => {
  const failedAt = steps.findIndex(({ conclusion }) => conclusion === 'failure');
  const testAt = steps.findIndex(({ name }) => name === testStep);
  return failedAt !== -1 && testAt !== -1 && failedAt < testAt;
};

/**
 * `checks` as a record keeps them, each of the first `MOST_FAILED_CHECKS` failed Actions jobs with
 * its log, read one at a time until the pass's minute ends at `until`. Undefined for no
 * record on this pass: given up, a read the reader says to try again, which it reports, or a
 * record whose first read would start after `until`, which the next pass reads.
 */
const withLogs = async (
  { reader, clock, failed, testStep: testStepOf }: CheckReadOptions,
  url: string,
  checks: readonly FinishedCheck[],
  signal: AbortSignal,
  until: number,
): Promise<HeadCheck[] | undefined> => {
  const recorded: HeadCheck[] = [];
  const testStep = testStepOf?.(pullRequestOf(url).repo);
  let read = 0;
  for (const { job, ...check } of checks) {
    if (job === undefined || checkPassed(check.conclusion) || read >= MOST_FAILED_CHECKS) {
      recorded.push(check);
      continue;
    }
    read++;
    if (clock().getTime() >= until) {
      if (read === 1) return undefined;
      recorded.push({ ...check, log: { unread: LATE } });
      continue;
    }
    let log: CheckLog;
    try {
      log = await reader.log(url, job, signal);
    } catch (error) {
      if (!signal.aborted) failed(`reading the job logs of ${url}`, error);
      return undefined;
    }
    if (signal.aborted) return undefined;
    let steps: readonly JobStep[] | undefined;
    try {
      steps = testStep === undefined ? undefined : await reader.steps?.(url, job, signal);
    } catch (error) {
      if (!signal.aborted) failed(`reading the job steps of ${url}`, error);
      return undefined;
    }
    if (signal.aborted) return undefined;
    recorded.push({
      ...check,
      log,
      ...(testStep !== undefined && steps !== undefined && failedBefore(steps, testStep)
        ? { beforeTests: true as const }
        : {}),
    });
  }
  return recorded;
};

/**
 * The URL of the open pull request `batch` claimed, only for the latest of its rounds on tap, so a
 * pass reads it once.
 */
const claimedOpenOf = (state: State, batch: Batch): string | undefined => {
  const { repo, issue, claimedPullRequest } = batch;
  if (repo === undefined || claimedPullRequest === undefined) return undefined;
  const latest = batchesOf(state, repo, issue).findLast(({ lane }) => lane.kind === 'on_tap');
  const url = claimedPullRequestUrl(repo, issue);
  return latest === batch && batch.pullRequestEnds?.[url] === undefined ? url : undefined;
};

/**
 * The open pull request the ledger of `batch`, on tap, opened, whoever pushed to it last, while its
 * checks are followed past someone else's push.
 */
const followedOpenOf = (
  state: State,
  batch: Batch,
  { followsHandPushes, waitsForVerdict, waitDraftOwed }: CheckReadOptions,
): string | undefined => {
  const url = openedPullRequest(state, batch.id);
  if (batch.lane.kind !== 'on_tap' || url === undefined || batch.pullRequestEnds?.[url]) {
    return undefined;
  }
  const followed =
    followsHandPushes === true ||
    waitsForVerdict?.(state, batch, url) === true ||
    waitDraftOwed?.(state, batch.id) === true;
  return followed ? url : undefined;
};

/** One pass: reads the checks on the head of every open pull request, and records what changed. */
export const recordChecks = async (
  options: CheckReadOptions,
  signal: AbortSignal,
): Promise<void> => {
  const { log, reader, clock, failed } = options;
  const record = (
    event: Extract<
      RecordedEvent,
      { type: 'pull_request.checks_pending' | 'pull_request.checks_finished' }
    >,
  ): void => {
    const decision = log.issue({ kind: 'record', event }, clock());
    if (decision.kind === 'refused') {
      failed(`recording the checks of ${event.pullRequest}`, new Error(decision.reason));
    }
  };
  const until = clock().getTime() + LOG_READS_MS;
  for (const batchId of [...log.state().batches.keys()]) {
    if (signal.aborted) return;
    // Each batch as the log has it now: other writers append beside the pass.
    const state = log.state();
    const batch = state.batches.get(batchId);
    const opened = batch && openOf(state, batch)?.url;
    const url =
      opened ?? (batch && (followedOpenOf(state, batch, options) ?? claimedOpenOf(state, batch)));
    if (batch === undefined || url === undefined) continue;
    const latest = batch.pullRequestChecks?.[url];
    let head: string;
    let read: readonly ReadCheck[];
    try {
      head = await reader.head(url, signal);
      // Every pass reads them again: a re-run, or a check that registered late, changes them.
      read = await reader.checks(url, head, signal);
    } catch (error) {
      failed(`reading the checks of ${url}`, error);
      continue;
    }
    // A pass given up at its deadline records nothing more.
    if (signal.aborted) return;
    const followed = followedOpenOf(state, batch, options) === url;
    if (followed && !pushedByBatch(state, batch.id, head)) {
      await options.mergeHandHead?.({ batch, pullRequest: url, head });
      if (signal.aborted) return;
    }
    // The latest record, when it is of this head: a record of another never counts for it.
    const before = latest?.head === head ? latest : undefined;
    const finished: FinishedCheck[] = [];
    for (const { conclusion, ...check } of read) {
      if (conclusion !== undefined) finished.push({ ...check, conclusion });
    }
    // No check at all is finished only on a pass after one that recorded this head: the
    // repository's workflows may not have registered theirs yet.
    if (finished.length === read.length && (read.length > 0 || before !== undefined)) {
      const checks = kept(finished);
      if (before?.kind === 'finished' && sameHeadChecks(before, checks)) continue;
      // Only a record about to be written reads a log, so an unchanged one never reads it again.
      // A claimed pull request's author wrote its workflow, and someone else pushed one the batch
      // no longer follows, so none of their log text is read.
      const logged =
        opened === undefined
          ? checks.checks.map(({ job, ...check }) => check)
          : await withLogs(options, url, checks.checks, signal, until);
      if (signal.aborted) return;
      if (logged === undefined) continue;
      record({
        type: 'pull_request.checks_finished',
        batchId,
        pullRequest: url,
        head,
        ...checks,
        checks: logged,
      });
    } else if (before?.kind !== 'pending') {
      const since = clock().toISOString();
      record({ type: 'pull_request.checks_pending', batchId, pullRequest: url, head, since });
    }
  }
};
