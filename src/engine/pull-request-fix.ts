// What sends a batch on tap back to a fix step: the latest base check of its open pull request's
// head, the commit of its latest push, conflicted or failed on the merged tree, else the latest
// record of the checks on that head finished with a check that failed, else the recorded reviews
// of someone in the Brewery's `users` that ask for changes and have not sent it back
// (docs/design/intake/open-pull-requests.md). Pure: the supervisor reads it to issue the command,
// and decide reads it again to act on it.

import {
  type AskedReview,
  type GravityReading,
  type HeadCheck,
  MOST_FAILED_CHECKS,
} from '../schemas/events.ts';
import { dispositionsOf } from '../schemas/out-doc.ts';
import type { FixCause } from './decide.ts';
import {
  type Attempt,
  type BaseCheck,
  type Batch,
  baseChecksOn,
  type Pause,
  pauseOf,
  pauseOn,
  roundRouteOf,
  type State,
  unendedPullRequests,
} from './fold.ts';
import { checkPassed, neverRan } from './pr-checks.ts';
import { askedOf } from './pr-reviews.ts';
import { openOf } from './pull-request.ts';
import type { Recipe, Recipes } from './recipes.ts';

/** An open pull request whose checks failed on the head the batch pushed, with the failed ones. */
export interface FailedPullRequest {
  pullRequest: string;
  head: string;
  failed: readonly HeadCheck[];
}

/**
 * The open pull request of `batch` whose latest record of checks finished with a failure on the
 * commit of the batch's latest push; `undefined` while they run or passed, for a head someone else
 * pushed, and once the pull request ended or its branch moved.
 */
export const failedPullRequest = (state: State, batch: Batch): FailedPullRequest | undefined => {
  const open = openOf(state, batch);
  if (open === undefined) return undefined;
  const latest = batch.pullRequestChecks?.[open.url];
  if (latest?.kind !== 'finished' || latest.head !== open.head) return undefined;
  // A person's skip left this head as it is.
  const left = batch.pullRequestLeft;
  if (left?.pullRequest === open.url && left.head === open.head) return undefined;
  // The record before the checks of this head run again says nothing of their rerun.
  const rerun = batch.pullRequestRerun?.[open.url];
  if (rerun?.head === open.head && !rerun.ran) return undefined;
  // A record keeps the failed checks first, so the checks it left out never hide a failure.
  const failed = failedOn(batch, open.url, open.head);
  return failed.length === 0 ? undefined : { pullRequest: open.url, head: open.head, failed };
};

/**
 * The first problem of the open pull request of `batch` on the head of its latest push: its latest
 * base check of that head conflicted or failed on the merged tree, else its checks failed on the
 * head, else reviews ask for changes. A check either conflicts or
 * runs the merged tree, never both.
 */
export type PullRequestProblem =
  | ({ kind: 'checks' } & FailedPullRequest)
  | {
      kind: 'merged_check';
      pullRequest: string;
      head: string;
      check: BaseCheck & { failed: GravityReading };
    }
  | {
      kind: 'conflict';
      pullRequest: string;
      head: string;
      check: BaseCheck & { conflicts: readonly string[] };
    }
  | {
      kind: 'review';
      pullRequest: string;
      head: string;
      reviews: readonly AskedReview[];
      /** How many more the record left out. */
      more: number;
    };

export const pullRequestProblem = (state: State, batch: Batch): PullRequestProblem | undefined => {
  const open = openOf(state, batch);
  if (open === undefined) return undefined;
  // A person's skip left this head as it is, whatever was wrong with it.
  const left = batch.pullRequestLeft;
  if (left?.pullRequest === open.url && left.head === open.head) return undefined;
  // Only a check that names this head: one without a head may be of an older one.
  const latest = baseChecksOn(batch, open.url, open.head).at(-1);
  if (latest?.head === open.head && latest.conflicts !== undefined) {
    const check = { ...latest, conflicts: latest.conflicts };
    return { kind: 'conflict', pullRequest: open.url, head: open.head, check };
  }
  if (latest?.head === open.head && latest.failed !== undefined) {
    const check = { ...latest, failed: latest.failed };
    return { kind: 'merged_check', pullRequest: open.url, head: open.head, check };
  }
  const failed = failedPullRequest(state, batch);
  if (failed !== undefined) return { kind: 'checks', ...failed };
  const { reviews, more } = askedOf(batch, open.url);
  if (reviews.length === 0) return undefined;
  return { kind: 'review', pullRequest: open.url, head: open.head, reviews, more };
};

/**
 * The GitHub Actions runs the failed `checks` belong to, each once: a job's link names its run
 * (`…/actions/runs/<run>/job/<job>`); a check with another link, or none, has no run to run again.
 */
export const runsOf = (checks: readonly HeadCheck[]): number[] => {
  const runs = new Set<number>();
  for (const { url } of checks) {
    const run = /\/actions\/runs\/(\d+)\/job\/\d+$/.exec(url ?? '')?.[1];
    if (run !== undefined) runs.add(Number(run));
  }
  return [...runs];
};

/**
 * The checks of `pullRequest` that failed on `head`, from the latest record of them: none when the
 * record is of another head or has not finished.
 */
export const failedOn = (batch: Batch, pullRequest: string, head: string): HeadCheck[] => {
  const record = batch.pullRequestChecks?.[pullRequest];
  if (record?.kind !== 'finished' || record.head !== head) return [];
  return record.checks.filter(({ conclusion }) => !checkPassed(conclusion));
};

/**
 * Why no rerun follows a failing-check round's `not-this-changes` for `failedChecks`:
 * `no_run` when a failed check has no Actions run to run again (a commit status, another app's
 * check), else `ran` when they already ran again on this head; `undefined` when a rerun follows.
 */
export const noRerunWhy = (
  batch: Batch,
  { pullRequest, head, failed }: FailedPullRequest,
): 'no_run' | 'ran' | undefined => {
  if (failed.some((check) => runsOf([check]).length === 0)) return 'no_run';
  return judgedRerunOf(batch, pullRequest, head) ? 'ran' : undefined;
};

/**
 * Whether the checks of `pullRequest` on `head` ran again for a round's judgment, not because they
 * never ran the tests: a head's checks run again once for it, and a rerun for checks that never ran
 * the tests after it leaves it so.
 */
export const judgedRerunOf = (batch: Batch, pullRequest: string, head: string): boolean => {
  const rerun = batch.pullRequestRerun?.[pullRequest];
  return rerun?.head === head && rerun.judged;
};

/**
 * The names of the failed checks when none of them ran the tests, and each has an Actions run to run
 * again; `undefined` when a failed check ran its tests or has no run, which count a round.
 */
const neverRanNames = ({ failed }: FailedPullRequest): string[] | undefined =>
  failed.every(
    (check, index) => neverRan(check, index < MOST_FAILED_CHECKS) && runsOf([check]).length === 1,
  )
    ? failed.map(({ name }) => name)
    : undefined;

/**
 * Whether a check that never ran the tests on `failedChecks` never ran them on the rerun before this
 * record either, the same head and the same check: no further rerun, the batch stops.
 */
export const neverRanAgain = (batch: Batch, failedChecks: FailedPullRequest): boolean => {
  const names = neverRanNames(failedChecks);
  const rerun = batch.pullRequestRerun?.[failedChecks.pullRequest];
  return (
    rerun?.head === failedChecks.head &&
    names?.some((name) => rerun.never?.includes(name) === true) === true
  );
};

/**
 * The names of the checks that never ran the tests when `failedChecks` runs them again without a
 * round; `undefined` when it does not, or when the same check never ran twice in a row.
 */
export const neverRanDue = (batch: Batch, failedChecks: FailedPullRequest): string[] | undefined =>
  neverRanAgain(batch, failedChecks) ? undefined : neverRanNames(failedChecks);

/**
 * The attempts of the rounds that went back for the failing checks of `pullRequest` on `head`: a
 * retry or an answered attempt is in the round of the attempt it follows.
 */
const checksAttempts = (batch: Batch, pullRequest: string, head: string): Attempt[] =>
  [...batch.steps.values()].flatMap((step) =>
    [...step.attempts.entries()].flatMap(([number, attempt]) => {
      const route = roundRouteOf(step, number);
      return route?.why === 'pull_request' &&
        route.cause === undefined &&
        route.pullRequest === pullRequest &&
        route.head === head
        ? [attempt]
        : [];
    }),
  );

/** Whether a round already went back for the failing checks of `pullRequest` on `head`. */
export const wentBackFor = (batch: Batch, pullRequest: string, head: string): boolean =>
  checksAttempts(batch, pullRequest, head).length > 0;

/**
 * Whether the failure of `failedChecks` is the failing-check round's own judgment, that
 * no change of the batch causes it: the round that went back for these checks on this
 * head ended with a `not-this-changes` disposition, and their runs have not run again for it yet.
 * Every failed check must have a run to run again: a failing commit status, which none runs again,
 * is never judged so, and a round that goes back for it on the same head stops the batch with
 * `no_rerun`.
 */
export const judgedNotOurs = (batch: Batch, failedChecks: FailedPullRequest): boolean => {
  if (noRerunWhy(batch, failedChecks) !== undefined) return false;
  const { pullRequest, head } = failedChecks;
  return checksAttempts(batch, pullRequest, head).some(
    (attempt) =>
      attempt.phase === 'finished' &&
      attempt.outcome.kind === 'succeeded' &&
      dispositionsOf(attempt.outcome.output).some(
        ({ disposition }) => disposition === 'not-this-changes',
      ),
  );
};

/** The cause a fix command names for `problem`. */
export const causeOf = (problem: PullRequestProblem): FixCause => {
  switch (problem.kind) {
    case 'checks':
      return { kind: 'checks' };
    case 'review':
      return { kind: 'review', reviews: problem.reviews.map(({ id }) => id) };
    case 'merged_check':
    case 'conflict':
      return { kind: problem.kind, tip: problem.check.tip };
    default:
      return problem satisfies never;
  }
};

/** The pull requests whose failure has sent `batch` back to brew a fix, each once. */
export const sentBackFrom = (batch: Batch): ReadonlySet<string> => {
  const pullRequests = new Set<string>();
  for (const step of batch.steps.values()) {
    for (const { route } of step.attempts.values()) {
      if (route?.why === 'pull_request') pullRequests.add(route.pullRequest);
    }
  }
  return pullRequests;
};

/**
 * Whether the fix round of `batch` is over: it was sent back from at least one pull request, and
 * every pull request it was sent back from has an end recorded.
 */
export const fixRoundEnded = (batch: Batch): boolean => {
  const sentBack = sentBackFrom(batch);
  return (
    sentBack.size > 0 &&
    [...sentBack].every((pullRequest) => batch.pullRequestEnds?.[pullRequest] !== undefined)
  );
};

/**
 * The pull requests of a Stuck `batch` once every one it was sent back from merged, which a person
 * merging by hand does while it waits: it is done as an on-tap batch is. None otherwise.
 */
export const mergedWhileStuck = (batch: Batch): string[] => {
  const sentBack = [...sentBackFrom(batch)];
  const merged =
    batch.lane.kind === 'stuck' &&
    sentBack.every((pullRequest) => batch.pullRequestEnds?.[pullRequest] === 'merged');
  return merged ? sentBack : [];
};

/**
 * Whether a person's pause holds the fix round `batch` would start: `pauseOn`, since `pauseOf`
 * passes over a batch on tap. A wind-down holds it too: the fix round waits for the next serve.
 */
export const fixHeld = (state: State, batch: Batch): boolean =>
  state.windDown !== undefined || pauseOn(state, batch) !== undefined;

/**
 * The pause a person is shown on `batch`: `pauseOf`'s, or on tap the one that holds its fix rounds
 * (`fixHeld`) while a pull request of it has not ended.
 */
export const shownPause = (state: State, batch: Batch): Pause | undefined =>
  unendedPullRequests(batch).length > 0 ? pauseOn(state, batch) : pauseOf(state, batch);

/**
 * Whether `problem` only runs the failed checks again, with no fix round: they never ran the tests,
 * or a round judged the failure not this change's.
 */
export const onlyReruns = (batch: Batch, problem: PullRequestProblem): boolean =>
  problem.kind === 'checks' &&
  (neverRanDue(batch, problem) !== undefined || judgedNotOurs(batch, problem));

/** Whether a fix round of `batch` waits on a pause: without it, its pull request would start one. */
export const fixRoundPaused = (state: State, batch: Batch): boolean => {
  if (pauseOn(state, batch) === undefined) return false;
  const problem = pullRequestProblem(state, batch);
  return problem !== undefined && !onlyReruns(batch, problem);
};

/** The step of `recipe` that opens the pull request, when it has a route back. */
export const pullRequestRoute = (recipe: Recipe): string | undefined => {
  const from = recipe.steps.find((stepId) => recipe.action(stepId) === 'openPullRequest');
  if (from === undefined) return undefined;
  const routed =
    recipe.routesTo(from, 'pull_request') !== undefined ||
    recipe.routesTo(from, 'conflict') !== undefined;
  return routed ? from : undefined;
};

/** Whether the recipe `name` has a way back from its pull request, without which no fix round starts. */
export const recipeHasWayBack = (recipes: Recipes, name: string): boolean => {
  const recipe = recipes.find(name);
  return recipe !== undefined && pullRequestRoute(recipe) !== undefined;
};

/** The route a pull request's problem takes from `from`: a conflict's own, if any. */
export const pullRequestWhy = (
  recipe: Recipe,
  from: string,
  conflict: boolean,
): 'pull_request' | 'conflict' =>
  conflict && recipe.routesTo(from, 'conflict') !== undefined ? 'conflict' : 'pull_request';
