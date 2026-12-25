// A brewed pull request is a draft until its merge brief is posted, and ready for review exactly
// while that brief is current: marked ready once the brief is current, and turned back
// to a draft once it is not (a new head outdated it, or a re-run of its head no longer passes),
// while the pull request is still the batch's (`openOf`). Each mark through the ledger, the `k`th
// of brief `n` as `[batch, "brief.<n>.ready.<k>"]` or `[batch, "brief.<n>.draft.<k>"]`, found on
// the code host before it is applied. A draft found where Foedrum had not started to turn the pull
// request into one is a person's: recorded as held, and no later brief marks it ready. While the
// brief stays current no mark is due, so the intake's pass looks for one (`recordDraftHolds`).

import { MergeBriefDraft, type MergeBriefReady } from '../schemas/status-comment.ts';
import type { BatchEffectKey } from '../schemas/store.ts';
import type { CommandLog } from './command-log.ts';
import type { DriverEffects } from './driver.ts';
import { effectKey } from './effect-key.ts';
import type { State } from './fold.ts';
import { briefNow, latestBrief } from './merge-brief.ts';
import { headNotPushed, openedDraftless, someoneElsePushed } from './pull-request.ts';
import type { Recipes } from './recipes.ts';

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

/** Whether a draft mark of briefs 1 to `n` of `batchId` found the pull request a draft already. */
const heldByPerson = (state: State, batchId: string, n: number): boolean => {
  for (let brief = 1; brief <= n; brief++) {
    for (let k = marks(state, batchId, brief, 'draft'); k > 0; k--) {
      const mark = MergeBriefDraft.safeParse(
        state.effects.get(effectKey.encode(markKey(batchId, brief, 'draft', k))),
      );
      if (mark.success && 'held' in mark.data) return true;
    }
  }
  return false;
};

/** Whether the ledger recorded that a person holds the pull request of `batchId` as a draft. */
export const draftHeld = (state: State, batchId: string): boolean =>
  heldByPerson(state, batchId, latestBrief(state, batchId).next - 1);

/**
 * Whether the pull request of `batchId` is a draft by its marks: it opens as one, and stays one
 * until a mark made it ready, and again once one turned it back, unless its repository cannot have
 * drafts, which the open records when it was refused one.
 */
export const stillDraft = (state: State, batchId: string): boolean => {
  for (let n = latestBrief(state, batchId).next - 1; n >= 1; n--) {
    const drafted = marks(state, batchId, n, 'draft');
    if (marks(state, batchId, n, 'ready') > drafted) return false;
    if (drafted > 0) {
      const last = effectKey.encode(markKey(batchId, n, 'draft', drafted));
      const mark = MergeBriefDraft.safeParse(state.effects.get(last));
      return !(mark.success && 'draftless' in mark.data);
    }
  }
  return !openedDraftless(state, batchId);
};

/**
 * Whether a draft on the code host is a person's, by the marks of `batchId`: a draft mark that found
 * the pull request a draft already (`held`) of any brief, or more marks to ready than to a draft of
 * its latest brief, so Foedrum made it ready and did not turn it back.
 */
export const personsDraft = (state: State, batchId: string): boolean => {
  const { next, latest } = latestBrief(state, batchId);
  if (latest === undefined) return false;
  const n = next - 1;
  return (
    heldByPerson(state, batchId, n) ||
    marks(state, batchId, n, 'ready') > marks(state, batchId, n, 'draft')
  );
};

/** What one look at the draft states of the open pull requests reads and records with. */
export interface DraftHoldOptions {
  log: CommandLog;
  drafts: Pick<PullRequestDrafts, 'isDraft'>;
  recipes?: Recipes | undefined;
  clock: () => Date;
  failed: (what: string, error: unknown) => void;
}

/**
 * The open pull request of `batchId` that Foedrum marked ready and whose brief is still current,
 * with the key its next draft mark takes; `undefined` for any other, and once a hold is recorded.
 * Only while the brief is current: else the driver turns it into a draft itself, under that key.
 */
const markedReady = (
  state: State,
  batchId: string,
  recipes?: Recipes,
): { url: string; key: BatchEffectKey } | undefined => {
  const batch = state.batches.get(batchId);
  if (batch === undefined || draftHeld(state, batchId)) return undefined;
  const brief = briefNow(state, batch, recipes);
  if (brief === undefined) return undefined;
  const n = latestBrief(state, batchId).next - 1;
  const drafted = marks(state, batchId, n, 'draft');
  if (marks(state, batchId, n, 'ready') <= drafted) return undefined;
  return { url: brief.pullRequest, key: markKey(batchId, n, 'draft', drafted + 1) };
};

/**
 * Records a person's hold of each pull request Foedrum marked ready that is a draft again: nothing
 * else of its batch need change for that, so no draft mark would come to find it.
 */
export const recordDraftHolds = async (
  options: DraftHoldOptions,
  signal: AbortSignal,
): Promise<void> => {
  const { log, drafts, recipes, clock, failed } = options;
  for (const batchId of [...log.state().batches.keys()]) {
    if (signal.aborted) return;
    const open = markedReady(log.state(), batchId, recipes);
    if (open === undefined) continue;
    let draft: boolean;
    try {
      draft = await drafts.isDraft(open.url, signal);
    } catch (error) {
      failed(`reading the draft state of ${open.url}`, error);
      continue;
    }
    // Read again: the driver may have marked it while the code host answered.
    const still = markedReady(log.state(), batchId, recipes);
    if (!draft || signal.aborted || still?.key.effect !== open.key.effect) continue;
    const event = {
      type: 'effect.applied',
      key: effectKey.encode(open.key),
      result: { held: true },
    } as const;
    const decision = log.issue({ kind: 'record', event }, clock());
    if (decision.kind === 'refused') {
      failed(`recording the draft state of ${open.url}`, new Error(decision.reason));
    }
  }
};

/** What a due key does to which pull request. */
interface DueDraftState {
  pullRequest: string;
  to: 'ready' | 'draft';
}

/**
 * The draft state of each batch's pull request, for the driver: ready for review while its latest
 * merge brief is current, a draft again once it is not, after a mark that made it ready. Never once
 * someone else pushed to it, which the head its checks were read on can show before any base check
 * does, nor for a brief a later one replaced, whose pull request the later one marks.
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
  const due = (key: BatchEffectKey, pullRequest: string, to: DueDraftState['to']) => {
    dues.set(effectKey.encode(key), { pullRequest, to });
    return [key];
  };
  return {
    due: (state, batchId) => {
      const batch = state.batches.get(batchId);
      if (batch === undefined) return [];
      const { next, latest } = latestBrief(state, batchId);
      const n = next - 1;
      if (latest === undefined) return [];
      // Ready on the code host while it has one more mark to ready than to a draft.
      const ready = marks(state, batchId, n, 'ready');
      const drafted = marks(state, batchId, n, 'draft');
      if (briefNow(state, batch, recipes) !== undefined) {
        if (heldByPerson(state, batchId, n)) return [];
        return ready > drafted
          ? []
          : due(markKey(batchId, n, 'ready', ready + 1), latest.pullRequest, 'ready');
      }
      // Whatever the batch's lane: a batch sent back, Stuck or cancelled leaves a brief behind.
      const { pullRequest } = latest;
      if (
        ready > drafted &&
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
        const { pullRequest, to } = dueFor(key);
        const draft = await host.isDraft(pullRequest, signal);
        if (to === 'ready') return draft ? undefined : { result: { ready: true } };
        if (!draft) return undefined;
        return { result: started.has(key) ? { draft: true } : { held: true } };
      },
      apply: async (key, signal): Promise<MergeBriefReady | MergeBriefDraft> => {
        const { pullRequest, to } = dueFor(key);
        if (to === 'ready') {
          await host.markReady(pullRequest, signal);
          return { ready: true };
        }
        started.add(key);
        return (await host.markDraft(pullRequest, signal)) === 'draft'
          ? { draft: true }
          : { draftless: true };
      },
    },
  };
};
