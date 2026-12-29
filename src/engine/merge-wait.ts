// What an open pull request of a batch on tap waits for before a person is to merge it, shared by
// `foedrum status`, the status comment, the lane label and the notify message, so none says to
// merge one that is not ready (docs/design/humans/states.md). Pure.

import { type Batch, type State, unendedPullRequests } from './fold.ts';
import { standingWaits } from './merge-after.ts';
import {
  briefNow,
  everyCheckPassed,
  heldBesideChecks,
  readyOf,
  reviewToFix,
} from './merge-brief.ts';
import { headNotPushed, openedPullRequest, openOf, someoneElsePushed } from './pull-request.ts';
import { draftHeld, stillDraft } from './ready-for-review.ts';
import type { Recipes } from './recipes.ts';
import { awaitsVerdict, checkedHead, verdictOn } from './review-verdict.ts';

export type Unready =
  'draft' | 'checks' | 'brief' | 'review' | 'pushed' | 'verdict' | 'after' | 'closed';

/** What a surface says in place of `merge a pull request`. */
export const unreadyWords: Record<Unready, string> = {
  draft: 'mark a draft pull request ready',
  checks: 'no merge yet, a pull request waits for green checks',
  brief: 'no merge yet, a pull request waits for its merge brief',
  review: 'no merge yet, a pull request waits for the fix round of its review',
  pushed: 'look at a pull request someone else pushed to',
  verdict: "no merge yet, a pull request waits for the Barkeeper's review",
  after: 'no merge yet, a pull request waits for another one to merge',
  closed: 'decide on a pull request that waits for one closed without a merge',
};

const unreadyOf = (
  state: State,
  batch: Batch,
  url: string,
  recipes?: Recipes,
): Unready | undefined => {
  // One the ledger did not open gets no brief and no draft mark.
  if (url !== openedPullRequest(state, batch.id)) return undefined;
  // Before the rest: green checks and a verdict make none ready while it waits for another.
  const after = standingWaits(batch, url);
  if (after.length > 0) return after.some(({ closed }) => closed) ? 'closed' : 'after';
  // Where it waits for verdicts, a checked head is ready once it has one, whoever pushed it.
  if (awaitsVerdict(state, batch, url)) {
    const head = checkedHead(state, batch, url, recipes);
    if (head !== undefined) {
      if (verdictOn(batch, url, head) === undefined) return 'verdict';
      return draftHeld(state, batch.id) ? 'draft' : undefined;
    }
  }
  // Once their push is found no check is read again (`openOf`), so no earlier pass counts.
  if (someoneElsePushed(state, batch, url)) return 'pushed';
  const followed = openOf(state, batch) !== undefined;
  const record = batch.pullRequestChecks?.[url];
  const theirs = record !== undefined && headNotPushed(state, batch, url);
  if (theirs && !followed) return 'pushed';
  // No brief comes for someone else's head, nor once the latest push pushed nothing: the checks
  // read last and the draft marks are all that says whether it is ready.
  if (theirs || !followed) {
    const failing =
      record !== undefined && !(record.kind === 'finished' && everyCheckPassed(record.checks));
    if (failing) return 'checks';
    // One someone else pushed that something holds back is no draft to mark ready.
    if (theirs && heldBesideChecks(batch, url, record.head, recipes)) return 'pushed';
    return stillDraft(state, batch.id) ? 'draft' : undefined;
  }
  // A person's hold outlasts the brief: named once nothing else is waited for.
  if (briefNow(state, batch, recipes) !== undefined) {
    return draftHeld(state, batch.id) ? 'draft' : undefined;
  }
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
