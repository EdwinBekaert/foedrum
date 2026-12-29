// The lane label of a batch of a Brewery issue: one `foedrum:<…>` label at a time on its issue, or
// on the Brewery issue that is a claimed batch's order, naming the person's action while the batch
// waits on them (docs/design/humans/github.md). Set through the ledger as the driver's effects,
// `[batchId, "label.<n>"]`, due when the lane's label is not the one the latest revision left.

import type { StuckReason } from '../schemas/events.ts';
import { LaneLabelName, LaneLabelRevision, RetiredLaneLabel } from '../schemas/lane-label.ts';
import type { BatchEffectKey } from '../schemas/store.ts';
import { openFollowedPullRequests } from './approved-plan.ts';
import type { IssueMarks } from './claim-effects.ts';
import { breweryIssueOf } from './claim-order-of.ts';
import { latestOf } from './claim-orders.ts';
import type { DriverEffects } from './driver.ts';
import { effectKey, numberedEffects } from './effect-key.ts';
import type { Batch } from './fold.ts';
import { same } from './issue-claims.ts';
import { mergeWaits, unreadyOnTap } from './merge-wait.ts';
import { batchRows, type SubOrderRow } from './order-end.ts';
import { orderEnd } from './order-end-rows.ts';
import { planApproval } from './plan-applied.ts';
import type { Recipes } from './recipes.ts';
import { type Repositories, recipesFor } from './shelf.ts';

/** The labels of the lanes, in the order a batch moves through them. */
export const laneLabels = LaneLabelName.options;

/** Every label a revision takes off: the lanes', and those an older Foedrum set. */
const anyLaneLabel: readonly string[] = [...laneLabels, ...RetiredLaneLabel.options];

/** The labels of an issue on the code host, as the Brewery's own identity sets them. */
export interface LaneLabelHost extends Pick<IssueMarks, 'labels' | 'addLabel' | 'removeLabel'> {
  /** Makes the label in the repository; nothing when it is there already. */
  createLabel(repo: string, label: string, signal?: AbortSignal): Promise<void>;
}

/** What a batch Stuck for `reason` asks of the person: an answer, a sign-off, or a look. */
export const kindOfStop = (reason: StuckReason): 'question' | 'plan' | 'stop' => {
  switch (reason.kind) {
    case 'plan_review':
      return 'plan';
    case 'needs_input':
    // An issue that changed since its approval waits for continue or stop, or for continue or
    // skip when a proof runs it again.
    case 'order_changed':
    case 'proof_changed':
    // An issue that holds what looks like a secret waits for continue, keep or stop.
    case 'sanitize':
    // A refused push waits for stop.
    case 'push_refused':
    // A guest tasting's brief waits for post or stop.
    case 'guest_brief':
      return 'question';
    default:
      return 'stop';
  }
};

const stuckLabels = {
  plan: 'foedrum:awaiting-approval',
  question: 'foedrum:awaiting-answer',
  stop: 'foedrum:stuck',
} as const;

/**
 * The label of `batch`'s lane: the person's action while it waits on them. None for a
 * cancelled batch, nor for one on tap that waits on nobody: its pull requests ended, its order's
 * sub-orders all merged, or it has none and no approved plan.
 */
export const laneLabel = (
  batch: Batch,
  /** Its order's sub-orders, in merge order, once it is split. */
  subOrders: readonly SubOrderRow[] = [],
): LaneLabelName | undefined => {
  const { lane } = batch;
  switch (lane.kind) {
    case 'ordered':
      return 'foedrum:ordered';
    case 'brewing':
      return 'foedrum:brewing';
    case 'conditioning':
      return 'foedrum:conditioning';
    case 'stuck':
      return stuckLabels[kindOfStop(lane.reason)];
    case 'on_tap': {
      if (openFollowedPullRequests(batch).length > 0) return 'foedrum:awaiting-merge';
      // A plan a person approved: its sub-orders brew until every one merged.
      return lane.pullRequests.length === 0 &&
        planApproval(batch) !== undefined &&
        orderEnd(subOrders)?.kind !== 'done'
        ? 'foedrum:sub-orders'
        : undefined;
    }
    case 'cancelled':
      return undefined;
    default:
      return lane satisfies never;
  }
};

const revisionKey = (batchId: string, revision: number): BatchEffectKey => ({
  batchId,
  effect: `label.${revision}`,
});

/** A revision of a lane label that is due: the issue, and the label it leaves, or none. */
interface DueLabel {
  issue: number;
  label: LaneLabelName | null;
}

export interface LaneLabelEffectsOptions {
  /** The Brewery's repository, `owner/name`, where its issues are. */
  brewery: string;
  host: LaneLabelHost;
  /** Tells which recipes have a way back from their pull request; without them, all do. */
  recipes?: Recipes;
  repositories?: Repositories | undefined;
}

/**
 * The lane label of every batch of a Brewery issue, for the driver: a revision whenever its lane's
 * label changes. A claimed batch's label is on the Brewery issue that is its order, once that is
 * recorded; its target issue keeps only `foedrum:claimed`.
 */
export const laneLabelEffects = (options: LaneLabelEffectsOptions): DriverEffects => {
  const { brewery, host, recipes, repositories } = options;
  // The revision behind each key `due` gave; the driver asks `due` before it applies a key.
  const dues = new Map<string, DueLabel>();
  const dueFor = (key: string): DueLabel => {
    const due = dues.get(key);
    if (due === undefined) throw new Error(`No lane label revision ${key} is due`);
    return due;
  };
  // GitHub's label names are case-insensitive.
  const has = (on: readonly string[], label: string): boolean =>
    on.some((name) => same(name, label));
  // The lane labels on the issue that are not `label`: the ones to take off.
  const others = (on: readonly string[], label: LaneLabelName | null): string[] =>
    on.filter((name) => has(anyLaneLabel, name) && (label === null || !same(name, label)));
  return {
    due: (state, batchId) => {
      const batch = state.batches.get(batchId);
      if (batch === undefined) return [];
      const issue = breweryIssueOf(state, batch);
      // An issue ordered again shows its latest batch: an older one never touches its labels.
      if (issue === undefined || !latestOf(state, batch, issue)) return [];
      const revisions = numberedEffects(
        state,
        (n) => revisionKey(batchId, n),
        LaneLabelRevision,
        "a lane label's revision",
      );
      const revision = revisions.length + 1;
      const previous = revisions.at(-1);
      // On tap with no pull request ready to merge, no merge waits on the person.
      const bound = recipes && recipesFor(recipes, state, batchId, repositories);
      const unready = unreadyOnTap(batch, mergeWaits(state, batch, bound));
      const notReady = unready === 'closed' ? 'foedrum:awaiting-answer' : null;
      const label =
        unready === undefined ? (laneLabel(batch, batchRows(state, batch)) ?? null) : notReady;
      // Nothing to show, or shown already; a batch cancelled before its first label has none.
      if (previous === undefined ? label === null : previous.label === label) return [];
      // An older Foedrum's on-tap label stays until the lane changes: no upgrade rewrites every
      // issue that ended on tap.
      if (previous?.label === 'foedrum:on-tap' && batch.lane.kind === 'on_tap') return [];
      const key = revisionKey(batchId, revision);
      dues.set(effectKey.encode(key), { issue, label });
      return [key];
    },
    target: {
      find: async (key, signal) => {
        const { issue, label } = dueFor(key);
        const on = await host.labels(brewery, issue, signal);
        const shown = (label === null || has(on, label)) && others(on, label).length === 0;
        return shown ? { result: { label } } : undefined;
      },
      apply: async (key, signal) => {
        const { issue, label } = dueFor(key);
        const on = await host.labels(brewery, issue, signal);
        if (label !== null && !has(on, label)) {
          await host.createLabel(brewery, label, signal);
          await host.addLabel(brewery, issue, label, signal);
        }
        for (const name of others(on, label)) await host.removeLabel(brewery, issue, name, signal);
        return { label };
      },
    },
  };
};
