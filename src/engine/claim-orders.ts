// The Brewery issue that is the order of a claimed target-repository issue. The driver
// opens it as an effect of the batch, so its number is what the ledger recorded for that effect;
// a batch that orders the issue again has the Brewery issue an earlier batch of it opened. Pure:
// everything here is read from the folded state.

import type { OrderTarget } from '../schemas/commands.ts';
import type { OrderRef } from '../schemas/events.ts';
import { aliasOf } from './batch-id.ts';
import {
  breweryIssueOf,
  cancelledAfter,
  claimOfOrder,
  claimOrderOf,
  leftBy,
} from './claim-order-of.ts';
import { effectKey } from './effect-key.ts';
import type { Batch, State } from './fold.ts';
import { claimStanding, releaseRef, same } from './issue-claims.ts';
import { splitDropped, splitMerged } from './order-end.ts';
import { claimedPullRequestOf } from './pull-request-claims.ts';
import { mayName, type VisibilityOf } from './sibling-pull-requests.ts';

/** A claimed target issue, and when its batch was ordered. */
export interface OpeningClaim {
  repo: string;
  issue: number;
  at: string | undefined;
  /** The target issue's title when the intake claimed it. */
  title?: string | undefined;
}

/**
 * The claimed batches that have not ended and have no Brewery issue recorded yet: the issue each
 * opens carries the target issue's recipe label from its opening, and the open effect stays due
 * until the ledger records it, so until then the intake cannot tell it from an order of the
 * Brewery's own, whatever lane the batch is in.
 */
export const openingClaims = (state: State): OpeningClaim[] =>
  [...state.batches.values()].flatMap((batch) =>
    batch.repo !== undefined &&
    dueStandingOf(state, batch, batch.repo) === 'held' &&
    claimOrderOf(state, batch.id).issue === undefined
      ? [{ repo: batch.repo, issue: batch.issue, at: batch.orderedAt, title: batch.claimedTitle }]
      : [],
  );

/** Whether a claimed batch has no Brewery issue recorded yet (`openingClaims`). */
export const claimOpening = (state: State): boolean => openingClaims(state).length > 0;

/** The code host stamps `created` and the driver's clock stamps the claim, which may differ a little. */
const clockSkewMs = 30_000;

/**
 * Whether the Brewery issue `found` can be the one `claim` opens: created no earlier than the claim
 * and titled as its target issue, `title`. What the log or the listing does not say never rules it
 * out.
 */
export const mayBeOpenedBy = (
  claim: OpeningClaim,
  found: { created: string; title?: string | undefined },
  title: string | undefined,
): boolean =>
  (claim.at === undefined || Date.parse(found.created) >= Date.parse(claim.at) - clockSkewMs) &&
  (title === undefined || found.title === undefined || found.title === title);

/**
 * The Brewery issue the sub-orders of `order` are kept under: a Brewery order's own number, a
 * claimed order's Brewery issue while it is alive.
 */
export const breweryNumberOf = (state: State, order: OrderRef): number | undefined =>
  order.repo === undefined ? order.issue : liveOrderOf(state, order);

/**
 * The claimed target issue the Brewery sub-order `batch` brews is part of, or undefined: a sub-order
 * of a Brewery order, or a claimed batch, is part of none.
 */
export const partOfClaimed = (
  state: State,
  batch: Batch,
): { repo: string; issue: number } | undefined => {
  const order = batch.repo === undefined ? state.subOrders.get(batch.issue)?.order : undefined;
  const claimed = order === undefined ? undefined : claimOfOrder(state, order);
  return claimed?.repo === undefined ? undefined : { repo: claimed.repo, issue: claimed.issue };
};

/**
 * The claimed issue a pull request of `batch` in `at` may name as the one it is part of: none where
 * a reader of that pull request could not read the claimed issue's repository, the rule a sibling
 * is named by.
 */
export const partOfNamed = (
  state: State,
  batch: Batch,
  at: string,
  visibility: VisibilityOf,
): { repo: string; issue: number } | undefined => {
  const claimed = partOfClaimed(state, batch);
  return claimed !== undefined && mayName(visibility, at, claimed.repo) ? claimed : undefined;
};

/** Whether `batch` is the latest batch of the Brewery issue `issue`, the one that labels it. */
export const latestOf = (state: State, batch: Batch, issue: number): boolean => {
  if (batch.repo !== undefined) return claimOfOrder(state, issue)?.id === batch.id;
  return (state.orders.get(issue) ?? state.subOrders.get(issue))?.batchIds.at(-1) === batch.id;
};

/** The issue's latest batch: in `repo`, or a Brewery issue's when `repo` is undefined. */
export const latestBatch = (
  batches: Iterable<Batch>,
  issue: number,
  repo: string | undefined,
): Batch | undefined =>
  [...batches]
    .filter(
      (batch) =>
        batch.issue === issue &&
        (repo === undefined
          ? batch.repo === undefined
          : batch.repo !== undefined && same(batch.repo, repo)),
    )
    .at(-1);

/**
 * The batch a command on the issue of `order` reaches: its latest, or, for the number of a claimed
 * order's Brewery issue, the latest claimed batch of that order.
 */
export const batchReached = (state: State, { issue, repo }: OrderRef): Batch | undefined =>
  latestBatch(state.batches.values(), issue, repo) ??
  (repo === undefined ? claimOfOrder(state, issue) : undefined);

/**
 * The Brewery issue that is the order of the target issue `order` while it is alive: known to the
 * latest batch of the issue, not found deleted and not closed by a cancel, read from the fold with
 * no call to GitHub.
 */
export const liveOrderOf = (state: State, { issue, repo }: OrderRef): number | undefined => {
  const latest = latestBatch(state.batches.values(), issue, repo);
  if (latest === undefined) return undefined;
  return leftBy(state, latest.id, claimOrderOf(state, latest.id).earlier?.issue);
};

/** What a person named when they named an issue: its order, its latest batch, and how to say it. */
export interface NamedWork {
  order: { issue: number; repo?: string };
  batch: Batch | undefined;
  name: string;
}

/**
 * The one reading of a number a command takes. `<n>` is the Brewery issue's own latest
 * batch, or the latest claimed batch whose order it is, with that claimed issue as its order.
 * `<alias>#<n>` is the target issue until its Brewery issue is open, then refused for `command`
 * with the number to use, and the target issue once more after a person deleted that Brewery issue.
 */
export const namedWork = (
  state: State,
  { alias, issue }: OrderTarget,
  repoOf: (alias: string) => string | undefined,
  command: string,
): NamedWork | { refused: string } => {
  if (alias === undefined) {
    const own = latestBatch(state.batches.values(), issue, undefined);
    const claimed = own === undefined ? claimOfOrder(state, issue) : undefined;
    const order: NamedWork['order'] =
      claimed?.repo === undefined ? { issue } : { issue: claimed.issue, repo: claimed.repo };
    return { order, batch: own ?? claimed, name: `#${issue}` };
  }
  const repo = repoOf(alias);
  if (repo === undefined) {
    return { refused: `foedrum.jsonc names no repository with the alias ${alias}` };
  }
  const name = `${alias}#${issue}`;
  const order = { issue, repo };
  const alive = liveOrderOf(state, order);
  if (alive !== undefined) {
    return { refused: `${name} is Brewery issue #${alive}; foedrum ${command} ${alive}` };
  }
  return { order, batch: latestBatch(state.batches.values(), issue, repo), name };
};

/**
 * The one reading of a batch id a command takes: no command takes one, so it is refused
 * for `command` with the number to use, `<alias>#<n>` until the Brewery issue is open.
 */
export const namedBatchId = (
  state: State,
  batchId: string,
  command: string,
): { refused: string } => {
  const batch = state.batches.get(batchId);
  if (batch === undefined) {
    return { refused: `${batchId} is no batch of the log; name an issue to foedrum ${command}` };
  }
  const alive = breweryIssueOf(state, batch);
  if (alive !== undefined) {
    return { refused: `${batchId} is Brewery issue #${alive}; foedrum ${command} ${alive}` };
  }
  const name = claimedName(batch);
  return {
    refused: `${batchId} is ${name}, whose Brewery issue is not open; foedrum ${command} ${name}`,
  };
};

/** A claimed batch's target issue as `<alias>#<n>`, or `owner/name#<n>` when its id has no alias. */
export const claimedName = (batch: Batch): string =>
  `${aliasOf(batch.id) ?? batch.repo}#${batch.issue}`;

/**
 * Whether the batch is cancelled and its claim ref is released, the last effect of its release.
 * Such a cancel owes nothing more, even an intake label or a close its ledger never recorded: a
 * later batch may hold that Brewery issue by now.
 */
export const cancelReleased = (state: State, batchId: string): boolean =>
  cancelledAfter(state, batchId, releaseRef);

/** Whether the claim ref of the batch is released: the last effect of its release is recorded. */
export const refReleased = (state: State, batchId: string): boolean =>
  state.effects.has(effectKey.encode({ batchId, effect: releaseRef }));

/**
 * Where the claim of `batch`, a batch of `repo`'s issue, stands by the effects its release is due
 * to apply now, from the folded state: `released` only once every one is recorded.
 */
export const dueStandingOf = (
  state: State,
  batch: Batch,
  repo: string,
): 'held' | 'releasing' | 'released' => {
  const ends = batch.pullRequestEnds ?? {};
  const { id: batchId, issue, lane } = batch;
  return claimStanding(
    // Only the keys count, and no key names the label.
    {
      batchId,
      repo,
      issue,
      lane,
      order: claimOrderOf(state, batchId),
      intakeLabel: '',
      splitMerged: splitMerged(state, batch),
      splitDropped: splitDropped(state, batch),
      refReleased: refReleased(state, batchId),
      closed: batch.closed,
      claimedPullRequest: claimedPullRequestOf(batch),
    },
    (url) => ends[url] ?? 'open',
    (key) => state.effects.has(effectKey.encode(key)),
  );
};

/**
 * Where the claim of `batch`, a batch of `repo`'s issue, stands, from the folded state: a cancel
 * whose claim ref is released stands released whatever else it is due.
 */
export const claimStandingOf = (
  state: State,
  batch: Batch,
  repo: string,
): 'held' | 'releasing' | 'released' =>
  cancelReleased(state, batch.id) ? 'released' : dueStandingOf(state, batch, repo);

/**
 * How a line that offers a command names a batch's work: the bare number of its Brewery issue,
 * which every shell passes as it is, or its target issue's `<alias>#<n>` until that is open. An
 * older batch of the issue goes by it too: a number means the latest, and no command names a
 * batch id.
 */
export const calledAs = (state: State, batch: Batch): string =>
  String(breweryIssueOf(state, batch) ?? claimedName(batch));

/** How a line says a batch's work: `#<n>` or `<alias>#<n>`, as `calledAs` reads it. */
export const saidAs = (state: State, batch: Batch): string => {
  const called = calledAs(state, batch);
  return /^\d+$/.test(called) ? `#${called}` : called;
};

/**
 * How a refusal says an order a person named: `#<n>`, its Brewery issue's while that is
 * alive, or `<owner>/<name>#<n>` for a target issue with none.
 */
export const orderSaid = (state: State, order: OrderRef): string => {
  if (order.repo === undefined) return `#${order.issue}`;
  const alive = liveOrderOf(state, order);
  return alive === undefined ? `${order.repo}#${order.issue}` : `#${alive}`;
};

/**
 * How `status` and `stuck` name a batch's issue: `#<n>` for a Brewery issue, `#<order> (<alias>#<n>)`
 * for a claimed one, and `<alias>#<n>` until its Brewery issue is opened.
 */
export const orderName = (state: State, batch: Batch): string => {
  if (batch.repo === undefined) return `#${batch.issue}`;
  const claimed = claimedName(batch);
  const { issue } = claimOrderOf(state, batch.id);
  return issue === undefined ? claimed : `#${issue} (${claimed})`;
};
