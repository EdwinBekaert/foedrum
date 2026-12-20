// The `open-pull-requests` input of a brewer that judges an order against the work in flight: the
// open pull requests of the order's target repository opened by a login in `users`, built from what
// the host listed and the fold, with no model.

import { bounded, indented } from '../brewers/input-text.ts';
import { pullRequestOf } from '../schemas/events.ts';
import { PathSafeId } from '../schemas/ids.ts';
import { repoFolder } from '../workspace/attempt-worktrees.ts';
import { breweryIssueOf } from './claim-order-of.ts';
import type { Batch, State } from './fold.ts';
import { same } from './issue-claims.ts';
import { openedPullRequest } from './pull-request.ts';

/** An open pull request of a target repository as the host lists it, untrusted. */
export interface OpenPullRequest {
  number: number;
  url: string;
  title: string;
  /** Its head branch. */
  branch: string;
  /** Its opener's login. */
  by: string;
  body: string;
  /** The files it changes, each with its patch when the host gives one. */
  files: readonly { path: string; patch?: string }[];
}

/** The text a brewer reads as its `open-pull-requests` input. */
export interface OpenPullRequestsInput {
  text: string;
}

/** The most of a pull request's body its entry holds, in UTF-8 bytes. */
const MAX_PULL_REQUEST_BODY_BYTES = 1024;

/** The most of a pull request's paths and patches its entry holds, in UTF-8 bytes. */
const MAX_PULL_REQUEST_PATCH_BYTES = 4 * 1024;

/** The most the whole list holds, in UTF-8 bytes. */
const MAX_OPEN_PULL_REQUESTS_BYTES = 64 * 1024;

/** The pull requests `batch` is on tap with or its ledger opened, each once. */
export const pullRequestsOf = (state: State, batch: Batch): string[] => {
  const opened = openedPullRequest(state, batch.id);
  const listed = batch.lane.kind === 'on_tap' ? batch.lane.pullRequests : [];
  return [...new Set([...listed, ...(opened === undefined ? [] : [opened])])];
};

/**
 * The branch a batch pushes, `foedrum/<brewery>/<batch>/<owner>.<name>`
 * (`src/workspace/attempt-worktrees.ts`), with the batch and the repository's folder captured.
 */
const PUSHED_BRANCH = /^foedrum\/[^/]+\/([^/]+)\/([^/]+)$/;

/**
 * The batch `branch` of `repo` names, when a batch could have pushed it. Anyone may name a head
 * branch, so a part that is no batch id is never returned to be printed.
 */
const batchNamedBy = (branch: string, repo: string): string | undefined => {
  const [, batch, folder] = PUSHED_BRANCH.exec(branch) ?? [];
  return folder === repoFolder(repo) && PathSafeId.safeParse(batch).success ? batch : undefined;
};

/**
 * The batch that opened pull request `number` of `repo`, whose head branch is `branch`: one the
 * store holds, else the one its branch names, since the store forgets archived batches.
 */
export const openingBatchOf = (
  state: State,
  { repo, number, branch }: { repo: string; number: number; branch: string },
): string | undefined => {
  const held = [...state.batches.values()].find((batch) =>
    pullRequestsOf(state, batch).some((url) => {
      const at = pullRequestOf(url);
      return at.number === number && same(at.repo, repo);
    }),
  );
  return held?.id ?? batchNamedBy(branch, repo);
};

/**
 * The list of `pulls`, in their order: those opened by a login in `users`, never the batch's own,
 * each with its title, branch, opener, body and changes cut to their limits, and the Brewery issue
 * of the batch it belongs to when it is one of the Brewery's own. Undefined for a batch that is no
 * claimed order.
 */
export const openPullRequestsInput = (
  state: State,
  batch: Batch,
  pulls: readonly OpenPullRequest[],
  users: readonly string[] | undefined,
): OpenPullRequestsInput | undefined => {
  const { repo } = batch;
  if (repo === undefined) return undefined;
  const own = pullRequestsOf(state, batch);
  const entries = pulls
    .filter(({ url, by }) => !own.includes(url) && (users ?? []).some((login) => same(login, by)))
    .map(({ number, url, title, branch, by, body, files }) => {
      const owner = [...state.batches.values()].find((other) =>
        pullRequestsOf(state, other).includes(url),
      );
      const issue = owner === undefined ? undefined : breweryIssueOf(state, owner);
      const changes = files
        .map(({ path, patch }) => (patch === undefined ? path : `${path}\n${patch}`))
        .join('\n');
      return [
        `- Pull request #${number} (${url})${issue === undefined ? '' : `, Brewery issue #${issue}`}, by ${by}, branch ${branch}`,
        `  Title: ${title}`,
        `  Body:\n${indented(bounded(body, MAX_PULL_REQUEST_BODY_BYTES, 'pull request body'))}`,
        `  Paths and patches:\n${indented(bounded(changes, MAX_PULL_REQUEST_PATCH_BYTES, 'pull request changes'))}`,
      ].join('\n');
    });
  const heading = `The open pull requests of ${repo} opened by a login in the Brewery's users, newest first:`;
  const text = [heading, ...entries].join('\n\n');
  return { text: bounded(text, MAX_OPEN_PULL_REQUESTS_BYTES, 'open pull requests input') };
};
