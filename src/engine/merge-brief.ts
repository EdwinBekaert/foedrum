// When a brewed pull request is ready to merge: the latest record of the checks on the head the
// batch pushed finished with none failed, its latest base check of that head found no conflict and
// no failing check on the merged tree, no recorded review of it has to start a fix round, and the
// batch is On tap. While the Barkeeper decides, the head also needs a verdict (review-verdict.ts).
// And the merge briefs the ledger recorded, one per ready record, and those outdated, to be hidden
// (docs/design/humans/github.md). Pure: the brief's effects and the status comment read it.

import { createHash } from 'node:crypto';
import type { HeadCheck } from '../schemas/events.ts';
import { MergeBrief } from '../schemas/status-comment.ts';
import { type BatchEffectKey, PushResult } from '../schemas/store.ts';
import { effectKey, numberedEffects } from './effect-key.ts';
import { type Batch, baseChecksOn, headChecksText, type State } from './fold.ts';
import { checkPassed } from './pr-checks.ts';
import { askedOf } from './pr-reviews.ts';
import { openOf, recordedPushes } from './pull-request.ts';
import { pullRequestProblem, recipeHasWayBack } from './pull-request-fix.ts';
import type { Recipes } from './recipes.ts';
import type { BriefLine } from './status-comment.ts';

/** The record of a pull request's checks that makes it ready to merge. */
export interface ReadyRecord {
  pullRequest: string;
  head: string;
  checks: readonly HeadCheck[];
  more?: number;
  /** The first 16 hex digits of the SHA-256 of its checks, as `sameHeadChecks` compares them. */
  digest: string;
}

/**
 * Whether every check of a finished record passed. A record keeps the failed checks first, so the
 * ones it left out passed too.
 */
export const everyCheckPassed = (checks: readonly HeadCheck[]): boolean =>
  checks.every(({ conclusion }) => checkPassed(conclusion));

/**
 * Whether a recorded review of the open pull request of `batch` still has to start a fix round,
 * which a recipe with no way back never does. With no `recipes` to ask, its recipe has a way back,
 * as every default recipe does.
 */
export const reviewToFix = (state: State, batch: Batch, recipes?: Recipes): boolean =>
  pullRequestProblem(state, batch)?.kind === 'review' && fixesReviews(batch, recipes);

const fixesReviews = (batch: Batch, recipes?: Recipes): boolean =>
  recipes === undefined ||
  batch.recipe === undefined ||
  recipeHasWayBack(recipes, batch.recipe.name);

/**
 * Whether something beside its checks holds `head` of `url` back: a conflict or a failing check on
 * the merged tree of that head (a merged tree not checked is not open, nor an older head's), or a
 * recorded review that has to start a fix round, unless the caller knows a verdict decided it.
 */
export const heldBesideChecks = (
  batch: Batch,
  url: string,
  head: string,
  recipes?: Recipes,
  reviewDecided = false,
): boolean => {
  const base = baseChecksOn(batch, url, head).at(-1);
  if (base?.conflicts !== undefined || base?.failed !== undefined) return true;
  // A person's skip left this head as it is.
  const left = batch.pullRequestLeft;
  if (reviewDecided || (left?.pullRequest === url && left.head === head)) return false;
  // Read from the record, not `reviewToFix`: that follows only a head the batch pushed, and a
  // recorded review holds the pull request whoever pushed to it since.
  return askedOf(batch, url).reviews.length > 0 && fixesReviews(batch, recipes);
};

/**
 * The record that makes the open pull request of `batch` ready to merge, or `undefined` while it
 * is not.
 */
export const readyOf = (state: State, batch: Batch, recipes?: Recipes): ReadyRecord | undefined => {
  // On tap, opened by its ledger, not ended, and its branch still the batch's push.
  const open = openOf(state, batch);
  if (open === undefined) return undefined;
  // The latest record only, and only of the head the batch pushed.
  const latest = batch.pullRequestChecks?.[open.url];
  if (latest?.kind !== 'finished' || latest.head !== open.head) return undefined;
  if (!everyCheckPassed(latest.checks)) return undefined;
  if (heldBesideChecks(batch, open.url, open.head, recipes)) return undefined;
  const { checks, more } = latest;
  return {
    pullRequest: open.url,
    head: open.head,
    checks,
    ...(more === undefined ? {} : { more }),
    digest: createHash('sha256').update(headChecksText(latest)).digest('hex').slice(0, 16),
  };
};

/** The effect that posts the `n`th merge brief of `batchId`. */
export const briefKey = (batchId: string, n: number): BatchEffectKey => ({
  batchId,
  effect: `brief.${n}`,
});

/** The effect that hides the `n`th merge brief of `batchId` as outdated. */
export const hiddenKey = (batchId: string, n: number): BatchEffectKey => ({
  batchId,
  effect: `brief.${n}.hidden`,
});

/** The merge briefs the ledger recorded for `batchId`, the `n`th at `n - 1`. */
const recordedBriefs = (state: State, batchId: string): MergeBrief[] =>
  numberedEffects(state, (n) => briefKey(batchId, n), MergeBrief, 'a merge brief');

/** The latest merge brief the ledger recorded for `batchId`, if any, and the number of the next. */
export const latestBrief = (
  state: State,
  batchId: string,
): { next: number; latest: MergeBrief | undefined } => {
  const briefs = recordedBriefs(state, batchId);
  return { next: briefs.length + 1, latest: briefs.at(-1) };
};

/** Whether the ledger recorded the hide of the `n`th merge brief of `batchId`. */
const isHidden = (state: State, batchId: string, n: number): boolean =>
  state.effects.has(effectKey.encode(hiddenKey(batchId, n)));

/** Whether `brief` was posted for `record`: the same pull request, head and checks. */
const briefOf = (brief: MergeBrief | undefined, record: ReadyRecord): boolean =>
  brief?.pullRequest === record.pullRequest &&
  brief.head === record.head &&
  brief.digest === record.digest;

/** The latest merge brief of `batchId` while it is of `ready` and not hidden. */
export const currentBrief = (
  state: State,
  batchId: string,
  ready: ReadyRecord,
): MergeBrief | undefined => {
  const { next, latest } = latestBrief(state, batchId);
  return briefOf(latest, ready) && !isHidden(state, batchId, next - 1) ? latest : undefined;
};

/** The latest merge brief of `batch` while it is of the record that makes it ready now. */
export const briefNow = (state: State, batch: Batch, recipes?: Recipes): MergeBrief | undefined => {
  const ready = readyOf(state, batch, recipes);
  return ready === undefined ? undefined : currentBrief(state, batch.id, ready);
};

/**
 * What the status comment says of the open pull request of `batch`: its current brief; else its
 * latest brief shown on its head that no longer holds, while a re-run or a base check of that head
 * says otherwise or a review of it has to start a fix round; else that it has none; nothing once
 * no pull request of it is open.
 */
export const briefLine = (state: State, batch: Batch, recipes?: Recipes): BriefLine | undefined => {
  const now = briefNow(state, batch, recipes);
  if (now !== undefined) return now;
  const open = openOf(state, batch);
  if (open === undefined) return undefined;
  const { next, latest } = latestBrief(state, batch.id);
  const held =
    latest?.pullRequest === open.url &&
    latest.head === open.head &&
    !isHidden(state, batch.id, next - 1);
  return held ? { pullRequest: open.url, held: latest } : { pullRequest: open.url };
};

/**
 * The latest push of `batchId` that left its branch somewhere: at the commit it pushed, at someone
 * else's (`moved`), or gone. A push that pushed nothing (`empty`, `refused`, `held`, or one the
 * remote `rejected`) left it where the one before did.
 */
export const latestMove = (state: State, batchId: string): PushResult | undefined =>
  recordedPushes(state, batchId)
    .flatMap((recorded) => {
      const parsed = PushResult.safeParse(recorded);
      return parsed.success ? [parsed.data] : [];
    })
    .filter(
      ({ empty, refused, held, rejected }) =>
        empty !== true && refused === undefined && held === undefined && rejected === undefined,
    )
    .at(-1);

/** Whether `pushed` left the pull request's head at another commit than `head`, or at none. */
const movedFrom = (pushed: PushResult | undefined, head: string): boolean =>
  pushed !== undefined && (pushed.gone === true || (pushed.moved ?? pushed.commit) !== head);

/**
 * The merge briefs of `batch` to hide as outdated, by their number: recorded, not hidden yet, of a
 * pull request with no recorded end, and either of a head the pull request is no longer
 * at (the batch's latest push, or a base check that found someone else's push) or followed by a
 * later brief. A record that goes pending or fails on the same head outdates nothing.
 */
export const outdatedBriefs = (state: State, batch: Batch): { n: number; brief: MergeBrief }[] => {
  const briefs = recordedBriefs(state, batch.id);
  const pushed = latestMove(state, batch.id);
  return briefs.flatMap((brief, i) => {
    const n = i + 1;
    if (isHidden(state, batch.id, n)) return [];
    if (batch.pullRequestEnds?.[brief.pullRequest] !== undefined) return [];
    const branchMoved = batch.baseChecks?.some(
      (check) => check.pullRequest === brief.pullRequest && check.branchMoved !== undefined,
    );
    const outdated = n < briefs.length || branchMoved === true || movedFrom(pushed, brief.head);
    return outdated ? [{ n, brief }] : [];
  });
};
