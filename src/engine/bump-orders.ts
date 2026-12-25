// What serve reads and decides to order a Dependabot bump by itself
// (docs/design/intake/open-pull-requests.md): the open pull requests of a repository and one bump's
// facts, and the checks that tell a head to order from one to leave alone. The claim and the order
// are the intake's.

import type { Batch, State } from './fold.ts';
import { type BumpFacts, DEPENDABOT } from './guest-tasting.ts';
import { same } from './issue-claims.ts';
import type { PullRequestFacts } from './pull-request-claims.ts';

/** One open pull request as the repository's listing gives it. */
export interface ListedBump {
  number: number;
  /** The login that opened it, or undefined once that account is deleted. */
  author: string | undefined;
  /** The full sha of its head commit. */
  head: string;
  /** Whether it is a draft; a listing that does not say counts as one. */
  draft?: boolean;
}

/** A pull request as `foedrum pr` reads it, with what GitHub says of it for the Dependabot proof. */
export interface ReadBump extends PullRequestFacts {
  facts: BumpFacts;
}

/** What serve reads of a repository's pull requests; each rejects when GitHub does not answer. */
export interface BumpOrderReads {
  /** Every open pull request of `repo`. */
  list(repo: string, signal?: AbortSignal): Promise<readonly ListedBump[]>;
  /** The pull request `number` of `repo` as it stands now, its commits and files unread. */
  pull(repo: string, number: number, signal?: AbortSignal): Promise<PullRequestFacts>;
  /** The pull request `number` of `repo` as it stands now, with its facts. */
  read(repo: string, number: number, signal?: AbortSignal): Promise<ReadBump>;
}

/** Whether serve reads the facts of a pull request: only one Dependabot opened. */
export const openedByDependabot = ({ author }: ListedBump): boolean => author === DEPENDABOT;

/**
 * Whether serve may start a later round of a reviewed pull request by itself: one Dependabot or a
 * login of the Brewery's `users` opened. Any other gets one only from a person's `foedrum pr`,
 * which approves the new head.
 */
export const startsByItself = (listed: ListedBump, users: readonly string[]): boolean => {
  const { author } = listed;
  return (
    openedByDependabot(listed) ||
    (author !== undefined && users.some((login) => same(login, author)))
  );
};

/** The batches of the pull request `number` of `repo`, in the order they were ordered. */
export const batchesOf = (state: State, repo: string, number: number): Batch[] =>
  [...state.batches.values()].filter(
    (batch) => batch.repo !== undefined && same(batch.repo, repo) && batch.issue === number,
  );

/** Whether a batch of the pull request recorded `head`, in whatever lane it is. */
export const orderedAt = (state: State, repo: string, number: number, head: string): boolean =>
  batchesOf(state, repo, number).some((batch) => batch.claimedPullRequest?.head === head);

/**
 * Whether the archive holds a batch of the pull request `number`, named `<alias>-<number>` or
 * `<alias>-<number>-<k>`: the store forgot the heads it had, so none is ordered again. `folders`
 * are the batches with a folder in the state worktree, where one the store still knows has one too.
 */
export const archivedFor = (
  state: State,
  folders: ReadonlySet<string>,
  alias: string,
  number: number,
): boolean =>
  [...folders].some(
    (id) =>
      !state.batches.has(id) &&
      (id === `${alias}-${number}` || id.startsWith(`${alias}-${number}-`)),
  );

/**
 * The batch of the pull request that serve ordered and that stopped because its head moved. A
 * batch a person ordered has a `by`, and stays stopped for that person.
 */
export const movedBatchOf = (state: State, repo: string, number: number): Batch | undefined =>
  batchesOf(state, repo, number).find(
    ({ lane, claimedPullRequest, orderedBy }) =>
      claimedPullRequest !== undefined &&
      orderedBy === undefined &&
      lane.kind === 'stuck' &&
      lane.reason.kind === 'head_moved',
  );
