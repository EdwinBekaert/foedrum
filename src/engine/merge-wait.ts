// What an open pull request of a batch on tap waits for before a person is to merge it, shared by
// `foedrum status`, the status comment, the lane label and the notify message, so none says to
// merge one that is not ready (docs/design/humans/states.md). Pure.

import { type Batch, type State, unendedPullRequests } from './fold.ts';
import { briefNow, readyOf, reviewToFix } from './merge-brief.ts';
import { checkPassed } from './pr-checks.ts';
import {
  headNotPushed,
  latestPush,
  openedPullRequest,
  openOf,
  someoneElsePushed,
} from './pull-request.ts';
import { draftHeld } from './ready-for-review.ts';
import type { Recipes } from './recipes.ts';

export type Unready = 'draft' | 'checks' | 'brief' | 'review' | 'pushed';

/** What a surface says in place of `merge a pull request`. */
export const unreadyWords: Record<Unready, string> = {
  draft: 'mark a draft pull request ready',
  checks: 'no merge yet, a pull request waits for green checks',
  brief: 'no merge yet, a pull request waits for its merge brief',
  review: 'no merge yet, a pull request waits for the fix round of its review',
  pushed: 'look at a pull request someone else pushed to',
};

/** Whether the checks of a head someone else pushed passed, and no later push was found. */
const theirHeadPassed = (state: State, batch: Batch, url: string): boolean => {
  const record = batch.pullRequestChecks?.[url];
  if (record?.kind !== 'finished' || !headNotPushed(state, batch, url)) return false;
  // Where the branch was found: no check of a later head is read, so these say nothing of it.
  const found = [
    latestPush(state, batch.id)?.moved,
    ...(batch.baseChecks ?? [])
      .filter((check) => check.pullRequest === url)
      .map((check) => check.branchMoved),
  ];
  return (
    found.every((head) => head === undefined || head === record.head) &&
    record.checks.every(({ conclusion }) => checkPassed(conclusion))
  );
};

const unreadyOf = (
  state: State,
  batch: Batch,
  url: string,
  recipes?: Recipes,
): Unready | undefined => {
  // One the ledger did not open gets no brief and no draft mark.
  if (url !== openedPullRequest(state, batch.id)) return undefined;
  if (draftHeld(state, batch.id)) return 'draft';
  // Someone else's head gets no brief: its passed checks are all that says it is ready.
  if (theirHeadPassed(state, batch, url)) return undefined;
  // Once their push is found no check is read again (`openOf`), so none is waited for.
  if (someoneElsePushed(state, batch, url)) return 'pushed';
  if (batch.pullRequestChecks?.[url] !== undefined && headNotPushed(state, batch, url)) {
    return 'checks';
  }
  // Its latest push pushed nothing: Foedrum follows it no more, so no brief comes.
  if (openOf(state, batch) === undefined) return undefined;
  if (briefNow(state, batch, recipes) !== undefined) return undefined;
  if (reviewToFix(state, batch, recipes)) return 'review';
  return readyOf(state, batch, recipes) === undefined ? 'checks' : 'brief';
};

/** Each open pull request of `batch` that is not ready to merge, and what it waits for. */
export const mergeWaits = (
  state: State,
  batch: Batch,
  recipes?: Recipes,
): ReadonlyMap<string, Unready> =>
  new Map(
    unendedPullRequests(batch).flatMap((url) => {
      const on = unreadyOf(state, batch, url, recipes);
      return on === undefined ? [] : [[url, on] as const];
    }),
  );

/** What `batch` waits for while none of its open pull requests is ready to merge. */
export const unreadyOnTap = (
  batch: Batch,
  waits: ReadonlyMap<string, Unready>,
): Unready | undefined => {
  const each = unendedPullRequests(batch).map((url) => waits.get(url));
  return each.includes(undefined) ? undefined : each[0];
};
