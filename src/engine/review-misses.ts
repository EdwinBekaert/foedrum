// What reviews missed: an issue with the line `Missed in <owner>/<repo>#<n>`, opened after the
// review of that pull request finished, is one miss of that review. It counts when someone in
// `users` opened it, or when `foedrum file --missed-in` named that pull request in it.

import { isDeepStrictEqual } from 'node:util';
import { pullRequestOf } from '../schemas/events.ts';
import type { CommandLog } from './command-log.ts';
import type { State } from './fold.ts';
import { same } from './issue-claims.ts';
import { filedMisses } from './issue-ledger.ts';
import { heardKey } from './session-resume.ts';

/** The line of an issue that names a pull request, alone on it. */
const MISSED = /^Missed in ([\w.-]+\/[\w.-]+)#([1-9]\d*)[ \t]*\r?$/gm;

/** How far back the first read of a repository goes, however old the first review is. */
const LOOK_BACK_MS = 90 * 24 * 60 * 60_000;

export interface UpdatedIssue {
  number: number;
  author: string;
  created: string;
  updated: string;
  /** Empty for a pull request, which names no miss. */
  body: string;
}

export interface MissReader {
  /** Issues of `repo`, open or closed, updated at `since` or later, oldest update first. */
  updated(repo: string, since: string, signal?: AbortSignal): Promise<readonly UpdatedIssue[]>;
}

/** A pull request with a finished review: where its misses are recorded, and since when. */
interface Reviewed {
  batchId: string;
  pullRequest: string;
  /** When its first review finished, in ms. */
  at: number;
}

/** Each pull request with a finished review, by `owner/name#n` in lower case. */
export const reviewedPullRequests = (state: State): Map<string, Reviewed> => {
  const found = new Map<string, Reviewed>();
  for (const batch of state.batches.values()) {
    for (const { pullRequest, end, endedAt } of batch.headReviews ?? []) {
      // A review that failed is no review.
      if (end?.kind !== 'done') continue;
      const { repo, number } = pullRequestOf(pullRequest);
      const key = heardKey({ repo, issue: number });
      const at = Date.parse(endedAt as string);
      if (at >= (found.get(key)?.at ?? Number.POSITIVE_INFINITY)) continue;
      found.set(key, { batchId: batch.id, pullRequest, at });
    }
  }
  return found;
};

interface RecordMissesOptions {
  log: CommandLog;
  reader: MissReader;
  /** The Brewery and its repositories, whose issues may name a miss. */
  repos: readonly string[];
  users: readonly string[];
  /** The latest update read of each repository, from which the next read goes on. */
  cursors: Map<string, string>;
  clock: () => Date;
  failed: (what: string, error: unknown) => void;
}

/** Records each miss the issues updated since the last read name, once. */
export const recordMisses = async (
  { log, reader, repos, users, cursors, clock, failed }: RecordMissesOptions,
  signal: AbortSignal,
): Promise<void> => {
  const ends = [...reviewedPullRequests(log.state()).values()].map(({ at }) => at);
  if (ends.length === 0) return;
  // An issue opened after a review finished was also updated after it.
  const first = Math.max(Math.min(...ends), clock().getTime() - LOOK_BACK_MS);
  for (const repo of repos) {
    if (signal.aborted) return;
    const since = cursors.get(repo) ?? new Date(first).toISOString();
    let issues: readonly UpdatedIssue[];
    try {
      issues = await reader.updated(repo, since, signal);
    } catch (error) {
      failed(`reading the issues of ${repo} for what reviews missed`, error);
      continue;
    }
    const reviewed = reviewedPullRequests(log.state());
    // A ticket the Barkeeper filed is opened under gh's login, which need not be in `users`.
    const filed = filedMisses(log.state());
    for (const issue of issues) {
      const ofUser = users.some((user) => same(user, issue.author));
      const ticket = heardKey({ repo, issue: issue.number });
      for (const [, repository = '', number] of issue.body.matchAll(MISSED)) {
        const missed = heardKey({ repo: repository, issue: Number(number) });
        if (!ofUser && !filed.has(`${ticket} ${missed}`)) continue;
        const target = reviewed.get(missed);
        if (target === undefined || Date.parse(issue.created) <= target.at) continue;
        const { batchId, pullRequest } = target;
        // GitHub reads a name in any case: one case keeps one issue one miss.
        const named = { pullRequest, repo: repo.toLowerCase(), issue: issue.number };
        const known = log
          .state()
          .batches.get(batchId)
          ?.misses?.some((miss) => isDeepStrictEqual(miss, named));
        if (known) continue;
        const miss = { batchId, ...named, at: clock().toISOString() };
        log.issue({ kind: 'record', event: { type: 'pull_request.missed', ...miss } }, clock());
      }
    }
    cursors.set(repo, issues.at(-1)?.updated ?? since);
  }
};
