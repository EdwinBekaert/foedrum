// A brewed pull request is a draft until its merge brief is posted, and ready for review exactly
// while that brief is current: marked ready once the brief is current, and turned back
// to a draft once it is not (a new head outdated it, or a re-run of its head no longer passes),
// while the pull request is still the batch's. Where it waits for verdicts, it is ready exactly
// while its checked head has one, by the checks and not by the brief. Each mark through the
// ledger, the `k`th
// of brief `n` as `[batch, "brief.<n>.ready.<k>"]` or `[batch, "brief.<n>.draft.<k>"]`, found on
// the code host before it is applied. A draft found where Foedrum had not started to turn the pull
// request into one is a person's: recorded as held, and no later brief marks it ready until the
// code host says it is ready again. After a push that pushed nothing no brief comes, so a draft is
// recorded ready once the code host says so. No mark is due for any of these changes, so the
// intake's pass looks for them (`recordDraftHolds`). A pull request that waits for another is a
// draft until the wait ends, whatever else holds; where no brief follows, the end of the wait marks
// it ready again (`owedBack`).

import { MergeBriefDraft, type MergeBriefReady } from '../schemas/status-comment.ts';
import type { BatchEffectKey } from '../schemas/store.ts';
import type { CommandLog } from './command-log.ts';
import type { DriverEffects } from './driver.ts';
import { effectKey } from './effect-key.ts';
import type { Batch, State } from './fold.ts';
import { standingWaits } from './merge-after.ts';
import { briefNow, everyCheckPassed, heldBesideChecks, latestBrief } from './merge-brief.ts';
import {
  headNotPushed,
  latestPush,
  openedDraftless,
  openedPullRequest,
  ownPullRequestOf,
  pushedNothing,
  someoneElsePushed,
} from './pull-request.ts';
import type { Recipes } from './recipes.ts';
import { awaitsVerdict, checkedHead, presentHead, verdictOn } from './review-verdict.ts';
import { type Repositories, recipesFor } from './shelf.ts';

/** The draft state of a pull request on the code host, by its URL. */
export interface PullRequestDrafts {
  /** Whether the pull request is a draft. */
  isDraft(url: string, signal?: AbortSignal): Promise<boolean>;
  /** Marks it ready for review. */
  markReady(url: string, signal?: AbortSignal): Promise<void>;
  /** Turns it back into a draft; `draftless` when its repository cannot have drafts. */
  markDraft(url: string, signal?: AbortSignal): Promise<'draft' | 'draftless'>;
}

export interface ReadyForReviewEffectsOptions {
  host: PullRequestDrafts;
  /** Tells which recipes have a way back from their pull request; without them, all do. */
  recipes?: Recipes;
  repositories?: Repositories | undefined;
}

/** The `k`th mark of the pull request of the `n`th merge brief of `batchId`, ready or a draft. */
const markKey = (batchId: string, n: number, to: 'ready' | 'draft', k: number): BatchEffectKey => ({
  batchId,
  effect: `brief.${n}.${to}.${k}`,
});

/** How many marks of brief `n` of `batchId` to `to` the ledger recorded, numbered from 1. */
const marks = (state: State, batchId: string, n: number, to: 'ready' | 'draft'): number => {
  let k = 0;
  while (state.effects.has(effectKey.encode(markKey(batchId, n, to, k + 1)))) k++;
  return k;
};

/**
 * The last mark of briefs 0 to `n` of `batchId`: `ready`, or the reading of what its draft mark
 * recorded; `undefined` with no mark. Brief 0 is none: its ready mark is of a draft a person marked
 * ready before any brief.
 */
const lastMark = (state: State, batchId: string, n: number) => {
  for (let brief = n; brief >= 0; brief--) {
    const drafted = marks(state, batchId, brief, 'draft');
    if (marks(state, batchId, brief, 'ready') > drafted) return 'ready';
    if (drafted > 0) {
      const key = effectKey.encode(markKey(batchId, brief, 'draft', drafted));
      return MergeBriefDraft.safeParse(state.effects.get(key));
    }
  }
  return undefined;
};

/** Whether the last mark of `batchId` up to brief `n` is a draft mark that recorded `what`. */
const lastDraftRecorded = (
  state: State,
  batchId: string,
  n: number,
  what: 'held' | 'waited',
): boolean => {
  const last = lastMark(state, batchId, n);
  return last !== 'ready' && last?.success === true && what in last.data;
};

/**
 * Whether the last mark of `batchId` up to brief `n` found the pull request a draft already: a
 * ready mark after it lifted the hold.
 */
const heldByPerson = (state: State, batchId: string, n: number): boolean =>
  lastDraftRecorded(state, batchId, n, 'held');

/** Whether the ledger recorded that a person holds the pull request of `batchId` as a draft. */
export const draftHeld = (state: State, batchId: string): boolean =>
  heldByPerson(state, batchId, latestBrief(state, batchId).next - 1);

/**
 * Whether the pull request of `batchId` is a draft by its marks: it opens as one, and stays one
 * until a mark made it ready, and again once one turned it back. Not one from the start when the
 * open recorded it `draftless`.
 */
export const stillDraft = (state: State, batchId: string): boolean => {
  const last = lastMark(state, batchId, latestBrief(state, batchId).next - 1);
  if (last === undefined) return !openedDraftless(state, batchId);
  return last !== 'ready' && !(last.success && 'draftless' in last.data);
};

/**
 * Whether a draft on the code host is a person's, by the marks of `batchId`: a person's hold
 * (`held`) not lifted since, or more marks to ready than to a draft of its latest brief, or of
 * none, so Foedrum made it ready and did not turn it back. Where it waits for verdicts it may be
 * ready before its next brief, so the last mark of any brief tells.
 */
export const personsDraft = (state: State, batchId: string): boolean => {
  const { next, latest } = latestBrief(state, batchId);
  const n = next - 1;
  if (heldByPerson(state, batchId, n)) return true;
  if (latest?.awaitsVerdict === true) return lastMark(state, batchId, n) === 'ready';
  return marks(state, batchId, n, 'ready') > marks(state, batchId, n, 'draft');
};

/** What one look at the draft states of the open pull requests reads and records with. */
export interface DraftHoldOptions {
  log: CommandLog;
  drafts: Pick<PullRequestDrafts, 'isDraft'>;
  recipes?: Recipes | undefined;
  repositories?: Repositories | undefined;
  clock: () => Date;
  failed: (what: string, error: unknown) => void;
}

/** A mark a look at `url` records under `key` once the code host answers `draft`. */
interface AwaitedMark {
  url: string;
  key: BatchEffectKey;
  draft: boolean;
}

/** The pull request the marks of `batchId` are of: its latest brief's, else the one it opened. */
const markedPullRequest = (state: State, batchId: string): string | undefined =>
  latestBrief(state, batchId).latest?.pullRequest ?? openedPullRequest(state, batchId);

/** Whether the pull request the marks of `batch` are of waits for another to merge. */
const waits = (state: State, batch: Batch): boolean => {
  const url = markedPullRequest(state, batch.id);
  return url !== undefined && standingWaits(batch, url).length > 0;
};

/**
 * The pull request of `batch` while the driver holds it ready: its brief is current, or, where it
 * waits for verdicts, its checked head has one; never while it waits for another to merge.
 */
const madeReady = (state: State, batch: Batch, recipes?: Recipes): string | undefined => {
  if (waits(state, batch)) return undefined;
  const url = markedPullRequest(state, batch.id);
  if (url === undefined || !awaitsVerdict(state, batch, url)) {
    return briefNow(state, batch, recipes)?.pullRequest;
  }
  const head = checkedHead(state, batch, url, recipes);
  return head !== undefined && verdictOn(batch, url, head) !== undefined ? url : undefined;
};

/** Whether the last mark up to brief `n` turned the pull request into a draft for a wait. */
const waitDrafted = (state: State, batchId: string, n: number): boolean =>
  lastDraftRecorded(state, batchId, n, 'waited');

/**
 * Whether a draft a wait made of the pull request of `batchId` is still to be undone. Its checks are
 * followed past someone else's push so long, since `owedBack` decides on the head they name.
 */
export const waitDraftOwed = (state: State, batchId: string): boolean =>
  waitDrafted(state, batchId, latestBrief(state, batchId).next - 1);

/**
 * Whether the end of a wait is all that can give `url` back as ready. No brief follows a push that
 * pushed nothing or someone else's push, and Foedrum turns no such pull request into a draft but
 * for a wait, so there it undoes that draft once the head passed, and has its verdict where one is
 * waited for.
 */
const owedBack = (
  state: State,
  batch: Batch,
  url: string,
  n: number,
  recipes?: Recipes,
): boolean => {
  const record = batch.pullRequestChecks?.[url];
  if (batch.lane.kind !== 'on_tap' || batch.pullRequestEnds?.[url] !== undefined) return false;
  if (!waitDrafted(state, batch.id, n) || record?.kind !== 'finished') return false;
  const emptied =
    pushedNothing(latestPush(state, batch.id)) &&
    !someoneElsePushed(state, batch, url) &&
    record.head === presentHead(state, batch, url);
  if (!emptied && !headNotPushed(state, batch, url)) return false;
  return (
    everyCheckPassed(record.checks) &&
    !heldBesideChecks(batch, url, record.head, recipes) &&
    (!awaitsVerdict(state, batch, url) || verdictOn(batch, url, record.head) !== undefined)
  );
};

/** Whether a wait left a draft on someone else's head, which no brief follows either. */
const waitLeftTheirs = (state: State, batch: Batch, n: number): boolean => {
  const url = markedPullRequest(state, batch.id);
  return url !== undefined && waitDrafted(state, batch.id, n) && headNotPushed(state, batch, url);
};

/**
 * The mark the draft state of the pull request of `batchId` can bring: a ready one while it is open
 * and either a person holds it, or it is still a draft that no brief follows to mark ready (after a
 * push that pushed nothing, or left by a wait on someone else's head), or it is still a draft while
 * it waits for another, so one a person marks ready is turned back; else a person's hold of one
 * Foedrum marked ready. The latter only while Foedrum holds it ready (`madeReady`: its brief is
 * current, or its checked head has a verdict): else the driver turns it into a draft itself, under
 * that key.
 */
const awaitedMark = (
  state: State,
  batchId: string,
  { recipes, repositories }: Pick<DraftHoldOptions, 'recipes' | 'repositories'>,
): AwaitedMark | undefined => {
  const batch = state.batches.get(batchId);
  const n = latestBrief(state, batchId).next - 1;
  const next = (to: 'ready' | 'draft') => markKey(batchId, n, to, marks(state, batchId, n, to) + 1);
  const unmarked =
    stillDraft(state, batchId) &&
    (pushedNothing(latestPush(state, batchId)) ||
      (batch !== undefined && (waits(state, batch) || waitLeftTheirs(state, batch, n))));
  if (draftHeld(state, batchId) || unmarked) {
    // Not `openOf`: a push that pushed nothing leaves the pull request there to be marked ready.
    const url = batch && ownPullRequestOf(state, batch);
    return url === undefined ? undefined : { url, key: next('ready'), draft: false };
  }
  const bound = recipes && recipesFor(recipes, state, batchId, repositories);
  const url = batch && madeReady(state, batch, bound);
  if (url === undefined || !personsDraft(state, batchId)) return undefined;
  return { url, key: next('draft'), draft: true };
};

/**
 * Records a person's hold of each pull request Foedrum marked ready that is a draft again, and the
 * ready mark of each draft `awaitedMark` waits on once it is ready: nothing else of its batch need
 * change for either, so no mark of the driver's would come to find it.
 */
export const recordDraftHolds = async (
  options: DraftHoldOptions,
  signal: AbortSignal,
): Promise<void> => {
  const { log, drafts, clock, failed } = options;
  for (const batchId of [...log.state().batches.keys()]) {
    if (signal.aborted) return;
    const open = awaitedMark(log.state(), batchId, options);
    if (open === undefined) continue;
    let draft: boolean;
    try {
      draft = await drafts.isDraft(open.url, signal);
    } catch (error) {
      failed(`reading the draft state of ${open.url}`, error);
      continue;
    }
    // Read again: the driver may have marked it while the code host answered.
    const still = awaitedMark(log.state(), batchId, options);
    if (draft !== open.draft || signal.aborted || still?.key.effect !== open.key.effect) continue;
    const event = {
      type: 'effect.applied',
      key: effectKey.encode(open.key),
      result: open.draft ? ({ held: true } as const) : ({ ready: true } as const),
    } as const;
    const decision = log.issue({ kind: 'record', event }, clock());
    if (decision.kind === 'refused') {
      failed(`recording the draft state of ${open.url}`, new Error(decision.reason));
    }
  }
};

/** What a due key does to which pull request; `waited` is a draft mark of a wait. */
interface DueDraftState {
  pullRequest: string;
  to: 'ready' | 'draft';
  waited?: true | undefined;
}

/** What a draft mark of `due` records. */
const draftOf = ({ waited }: DueDraftState): MergeBriefDraft => ({
  draft: true,
  ...(waited === undefined ? {} : { waited }),
});

/**
 * The draft state of each batch's pull request, for the driver: ready for review while its latest
 * merge brief is current, a draft again once it is not, after a mark that made it ready. Never once
 * someone else pushed to it, which the head its checks were read on can show before any base check
 * does, nor while its latest push pushed nothing, nor for a brief a later one replaced, whose pull
 * request the later one marks. Where it waits for verdicts, ready only while its checked head has
 * one, a head someone else pushed too, and a draft again whenever the marks say ready and it has
 * none.
 */
export const readyForReviewEffects = (options: ReadyForReviewEffectsOptions): DriverEffects => {
  const { host, recipes } = options;
  // The draft marks this value started to apply: a draft found after one is Foedrum's own.
  const started = new Set<string>();
  // The pull request behind each key `due` gave; the driver asks `due` before it applies a key.
  const dues = new Map<string, DueDraftState>();
  const dueFor = (key: string): DueDraftState => {
    const due = dues.get(key);
    if (due === undefined) throw new Error(`No draft state ${key} is due`);
    return due;
  };
  const due = (
    key: BatchEffectKey,
    pullRequest: string,
    to: DueDraftState['to'],
    waited?: true,
  ) => {
    dues.set(effectKey.encode(key), { pullRequest, to, waited });
    return [key];
  };
  return {
    due: (state, batchId) => {
      const batch = state.batches.get(batchId);
      if (batch === undefined) return [];
      const { next, latest } = latestBrief(state, batchId);
      const n = next - 1;
      // Ready on the code host while it has one more mark to ready than to a draft.
      const ready = marks(state, batchId, n, 'ready');
      const drafted = marks(state, batchId, n, 'draft');
      const bound = recipes && recipesFor(recipes, state, batchId, options.repositories);
      const url = markedPullRequest(state, batchId);
      if (url === undefined) return [];
      // Whatever its checks, its verdict and its head say: a draft until the wait ends.
      if (waits(state, batch)) {
        return batch.pullRequestEnds?.[url] === undefined && lastMark(state, batchId, n) === 'ready'
          ? due(markKey(batchId, n, 'draft', drafted + 1), url, 'draft', true)
          : [];
      }
      if (owedBack(state, batch, url, n, bound)) {
        return due(markKey(batchId, n, 'ready', ready + 1), url, 'ready');
      }
      if (awaitsVerdict(state, batch, url)) {
        if (batch.pullRequestEnds?.[url] !== undefined) return [];
        if (madeReady(state, batch, bound) !== undefined) {
          return heldByPerson(state, batchId, n) || !stillDraft(state, batchId)
            ? []
            : due(markKey(batchId, n, 'ready', ready + 1), url, 'ready');
        }
        // No brief follows a push that pushed nothing, so a draft would never be marked ready again.
        return lastMark(state, batchId, n) !== 'ready' || pushedNothing(latestPush(state, batchId))
          ? []
          : due(markKey(batchId, n, 'draft', drafted + 1), url, 'draft');
      }
      if (latest === undefined) return [];
      if (briefNow(state, batch, bound) !== undefined) {
        if (heldByPerson(state, batchId, n)) return [];
        return ready > drafted
          ? []
          : due(markKey(batchId, n, 'ready', ready + 1), latest.pullRequest, 'ready');
      }
      // Whatever the batch's lane: a batch sent back, Stuck or cancelled leaves a brief behind.
      const { pullRequest } = latest;
      if (
        ready > drafted &&
        // No brief follows a push that pushed nothing, so a draft would never be marked ready again.
        !pushedNothing(latestPush(state, batchId)) &&
        batch.pullRequestEnds?.[pullRequest] === undefined &&
        !someoneElsePushed(state, batch, pullRequest) &&
        !headNotPushed(state, batch, pullRequest)
      ) {
        return due(markKey(batchId, n, 'draft', drafted + 1), latest.pullRequest, 'draft');
      }
      return [];
    },
    target: {
      find: async (key, signal) => {
        const mark = dueFor(key);
        const draft = await host.isDraft(mark.pullRequest, signal);
        if (mark.to === 'ready') return draft ? undefined : { result: { ready: true } };
        if (!draft) return undefined;
        return { result: started.has(key) ? draftOf(mark) : { held: true } };
      },
      apply: async (key, signal): Promise<MergeBriefReady | MergeBriefDraft> => {
        const mark = dueFor(key);
        if (mark.to === 'ready') {
          await host.markReady(mark.pullRequest, signal);
          return { ready: true };
        }
        started.add(key);
        return (await host.markDraft(mark.pullRequest, signal)) === 'draft'
          ? draftOf(mark)
          : { draftless: true };
      },
    },
  };
};
