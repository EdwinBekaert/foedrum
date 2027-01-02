// serve's small fixes, beside the ticks: each try a brewer makes runs once, and a change that was
// approved is pushed. A fix that cannot be pushed ends with why, and is never tried by itself again.

import { readNote } from '../brewers/attempt-notes.ts';
import { TEST_MAP_PATH } from '../checks/test-map.ts';
import { messageOf } from '../platform/errors.ts';
import { pullRequestOf } from '../schemas/events.ts';
import { FixChange, type FixEnd } from '../schemas/fix.ts';
import { type BatchEffectKey, PushResult } from '../schemas/store.ts';
import type { z } from '../schemas/zod.ts';
import { fixChangeRefusal, testsOnlyRefusal } from './fix-change.ts';
import { type FixResult, type FixSession, fixAttempt } from './fix-session.ts';
import { type Fix, fixesOf, fixKey } from './fixes.ts';
import type { Batch, State } from './fold.ts';
import { branchPushes, knownCommits } from './pull-request.ts';
import { foundIn, mergedOn, type PullRequestRepository } from './pull-request-actions.ts';
import { keptText } from './review-record.ts';
import type { ReviewSettings } from './review-session.ts';
import { presentHead } from './review-verdict.ts';
import { shortSha } from './status-comment.ts';

const STOPPED = 'serve stopped while it ran';
/** The longest change a fix keeps in the log for whoever approves it to read. */
const MAX_PATCH = 60_000;

/** What a fix needs of the repository of its pull request. */
export interface FixRepository
  extends Pick<PullRequestRepository, 'push' | 'sensitivePaths' | 'unmeasured'> {
  /** The test map the Brewery keeps of it; without it, the map is the repository's own. */
  testMap?: { text?: string } | undefined;
}

export interface FixRunsOptions {
  state: () => State;
  record: (key: BatchEffectKey, result: unknown) => Promise<unknown>;
  session: FixSession;
  repository: (repo: string) => FixRepository | undefined;
  /** The settings as they are now, read as a try starts. */
  settings?: () => ReviewSettings;
  /** The changed lines a fix may have, read at each try. */
  lines: () => number;
  /** How many sessions may run at once, read at each poll. */
  limit: () => number;
  /** Stops the fixes that run. */
  signal: AbortSignal;
  /** Told when a fix's record could not be made. */
  failed?: (what: string, error: unknown) => void;
}

type Change = z.infer<typeof FixChange>;

const movedTo = (head: string | undefined): string =>
  head === undefined
    ? 'the branch of the pull request is gone'
    : `the pull request has another head now, ${shortSha(head)}: order the fix again`;

// A fix is answered and pushed on tap only, so off tap nothing could take its change.
const offTap = ({ id, lane: { kind } }: Batch): string | undefined =>
  kind === 'on_tap'
    ? undefined
    : `batch ${id} is ${kind} now, and a small fix is pushed on tap only`;

const startOf = (batch: Batch, fix: Fix): string | undefined =>
  batch.starts?.[pullRequestOf(fix.pullRequest).repo.toLowerCase()]?.commit;

export const createFixRuns = ({
  state,
  record,
  session,
  repository,
  settings,
  lines,
  limit,
  signal,
  failed,
}: FixRunsOptions) => {
  const running = new Map<string, Promise<unknown>>();
  let sessions = 0;

  const end = (batchId: string, fix: Fix, result: FixEnd) =>
    record(fixKey(batchId, fix.n, 'end'), result);
  // Every reason may hold what a model, a remote or an error wrote.
  const unpushed = (batchId: string, fix: Fix, why: string) =>
    end(batchId, fix, { kind: 'unpushed', why: keptText(why, knownCommits(state(), batchId)) });

  const secretsFound = async (
    { push }: FixRepository,
    head: string,
    commit: string,
  ): Promise<string | undefined> => {
    const found = await push.secretScan(head, commit, signal);
    if (found.length === 0) return undefined;
    const places = found.map(({ kind, place }) => `${kind} in ${place}`).join(', ');
    return `its change holds what looks like a secret, or what the scan cannot read: ${places}`;
  };

  // Read where the batch started: at its head, a pull request could call any file a test.
  const mapText = async (
    at: FixRepository,
    start: string | undefined,
  ): Promise<string | undefined> => {
    if (at.testMap !== undefined) return at.testMap.text;
    if (start === undefined) return undefined;
    const read = await at.push.fileAt(start, TEST_MAP_PATH, signal);
    return read !== undefined && 'text' in read ? read.text : undefined;
  };

  // Read while the change is judged, so a read that fails leaves nothing pushed.
  const foundOf = async (
    batch: Batch,
    at: FixRepository,
    fix: Fix,
    commit: string,
  ): Promise<Pick<Change, 'found'>> => {
    const start = startOf(batch, fix);
    if (start === undefined) return {};
    const merged = mergedOn(state(), batch.id, at.push);
    const { sensitivePaths: paths = [], unmeasured } = at;
    const change = { start, merged, paths, unmeasured };
    return { found: await foundIn(at.push, change, commit, signal) };
  };

  /** The change a try's result leaves to be answered, or why nothing of it is pushed. */
  const judged = async (
    batch: Batch,
    at: FixRepository,
    fix: Fix,
    result: FixResult,
  ): Promise<Change | string> => {
    switch (result.kind) {
      case 'unchanged':
        return 'the brewer changed nothing';
      case 'mistake':
        return `the test shows a mistake in the code, so have nipper fix it or use foedrum send-back. The mistake: ${readNote(result.mistake).text}`;
      case 'failed':
        return `it failed: ${readNote(result.reason).text}`;
      default:
    }
    const { commit, patch } = result;
    const changed = await at.push.changedLines(fix.head, commit, signal);
    // An empty commit, or a change and its revert, leaves nothing to approve.
    if (patch === '' || changed.length === 0) return 'the brewer changed nothing';
    const beyond =
      fix.brewer === 'gauger'
        ? testsOnlyRefusal(changed, await mapText(at, startOf(batch, fix)))
        : undefined;
    const refusal =
      beyond ?? fixChangeRefusal(changed, lines()) ?? (await secretsFound(at, fix.head, commit));
    if (refusal !== undefined) return refusal;
    return patch.length > MAX_PATCH
      ? `its change is longer than ${MAX_PATCH} characters, too long for one small fix: use foedrum send-back`
      : { commit, patch, ...(await foundOf(batch, at, fix, commit)) };
  };

  const tried = async (batch: Batch, at: FixRepository, fix: Fix): Promise<void> => {
    const { n, time, pullRequest, head, brewer, order, refused } = fix;
    await record(fixKey(batch.id, n, `try.${time}`), {});
    let outcome: Change | string;
    try {
      const request = {
        attempt: fixAttempt(n, time),
        batchId: batch.id,
        pullRequest,
        head,
        brewer,
        order,
        ...(refused === undefined ? {} : { refusedWhy: refused }),
        ...(settings === undefined ? {} : { settings: settings() }),
      };
      const result = await session(request, signal);
      signal.throwIfAborted();
      const left = await judged(batch, at, fix, result);
      // Parsed before it is recorded: a record its schema refuses fails every later read of the log.
      outcome = typeof left === 'string' ? left : FixChange.parse(left);
    } catch (error) {
      outcome = signal.aborted ? STOPPED : `it failed: ${readNote(messageOf(error)).text}`;
    }
    if (typeof outcome === 'string') await unpushed(batch.id, fix, outcome);
    else await record(fixKey(batch.id, n, `change.${time}`), outcome);
  };

  /** Pushes the approved `commit`, or says why it is not pushed. */
  const pushed = async (
    batch: Batch,
    at: FixRepository,
    fix: Fix,
    commit: string,
  ): Promise<FixEnd | string> => {
    const rounds = branchPushes(state(), batch.id);
    const { branch } = PushResult.parse(rounds.at(-1));
    const tip = await at.push.remoteTip(branch, signal);
    // A serve that ended after its push finds the commit there already.
    if (tip !== commit) {
      if (tip !== fix.head) return movedTo(tip);
      const off = offTap(batch);
      if (off !== undefined) return off;
      const secrets = await secretsFound(at, fix.head, commit);
      if (secrets !== undefined) return secrets;
      const answer = await at.push.push(commit, branch, signal);
      if (answer !== undefined) {
        return `the remote rejected the push: ${readNote(answer.rejected).text}`;
      }
    }
    const { repo } = pullRequestOf(fix.pullRequest);
    return { kind: 'pushed', repo, round: rounds.length, commit };
  };

  const published = async (
    batch: Batch,
    at: FixRepository,
    fix: Fix,
    commit: string,
  ): Promise<void> => {
    let outcome: FixEnd | string;
    try {
      outcome = await pushed(batch, at, fix, commit);
    } catch (error) {
      // A serve that stops leaves the approval standing, and the next one pushes.
      if (signal.aborted) return;
      outcome = `it could not be pushed: ${readNote(messageOf(error)).text}`;
    }
    if (typeof outcome === 'string') await unpushed(batch.id, fix, outcome);
    else await end(batch.id, fix, outcome);
  };

  /** What `fix` needs done now, if anything. */
  const next = (
    batch: Batch,
    fix: Fix,
    windDown: boolean,
  ): (() => Promise<unknown>) | undefined => {
    const { pullRequest, head, change, approved, started } = fix;
    const ended = batch.pullRequestEnds?.[pullRequest];
    const stops = (why: string) => () => unpushed(batch.id, fix, why);
    if (ended !== undefined) return stops(`the pull request was ${ended} before it was pushed`);
    const at = repository(pullRequestOf(pullRequest).repo);
    if (at === undefined) return stops('foedrum.jsonc no longer names its repository');
    if (approved && change !== undefined) return () => published(batch, at, fix, change.commit);
    const present = presentHead(state(), batch, pullRequest);
    if (present !== head) return stops(movedTo(present));
    const off = offTap(batch);
    if (off !== undefined) return stops(off);
    if (change !== undefined) return undefined;
    if (started) return stops(STOPPED);
    if (windDown || sessions >= limit()) return undefined;
    sessions += 1;
    return () => tried(batch, at, fix).finally(() => (sessions -= 1));
  };

  return {
    /** Starts what is due, as far as the limit goes; never waits for a fix. */
    poll(): void {
      const folded = state();
      const { batches, windDown } = folded;
      for (const batch of batches.values()) {
        for (const fix of fixesOf(folded, batch.id)) {
          const key = `${batch.id}.${fix.n}`;
          if (fix.end !== undefined || running.has(key)) continue;
          const due = next(batch, fix, windDown !== undefined);
          if (due === undefined) continue;
          running.set(
            key,
            due()
              .catch((error: unknown) => failed?.(`recording fix ${fix.n} of ${batch.id}`, error))
              .finally(() => running.delete(key)),
          );
        }
      }
    },
    /** How many brewers it runs now. */
    sessions: (): number => sessions,
    /** Once every fix underway has recorded where it came to. */
    settled: (): Promise<unknown> => Promise.all(running.values()),
  };
};
