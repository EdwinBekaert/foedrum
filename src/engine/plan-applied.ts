// What the ledger holds of an approved plan applied as Brewery sub-issues: the keys of
// its effects, and the issues opened so far, which the plan comment and the status comment show.

import { isDeepStrictEqual } from 'node:util';
import { panelPlanOf } from '../schemas/pilot-panel.ts';
import { type PlannedSubOrder, type PlanReport, planOf } from '../schemas/plan.ts';
import type { BatchEffectKey } from '../schemas/store.ts';
import { z } from '../schemas/zod.ts';
import type { AttemptRef } from './attempt-key.ts';
import { effectKey } from './effect-key.ts';
import { attemptRecipeOf, type Batch, type State } from './fold.ts';
import { GATE_OUTPUT } from './recipes.ts';
import { scopeAt } from './scope-review.ts';
import { recordedStocktake } from './stocktake-record.ts';

/**
 * A sub-order's `doneWhen` as lines of a list: one check beside "Done when", more each on a line of
 * its own under it, every check `shown` as its text is.
 */
export const doneWhenLines = (
  doneWhen: readonly string[],
  shown: (check: string) => string,
): string[] => {
  const [only, ...more] = doneWhen;
  return only !== undefined && more.length === 0
    ? [`- Done when: ${shown(only)}`]
    : ['- Done when:', ...doneWhen.map((check) => `  - ${shown(check)}`)];
};

/**
 * A held order as its issue tells it: not ready, whatever its entry marked, for the reason the
 * entry gives or else that a person refines it first; `from` is what it came from.
 */
export const heldEntry = (
  subOrder: PlannedSubOrder,
  from = "a stocktake's walk-through",
): PlannedSubOrder => ({
  ...subOrder,
  ready: false,
  refinement:
    subOrder.refinement ??
    `it came from ${from}: refine it, add its recipe label and take needs-refinement off`,
});

/** What attempt `attempt` of `stepId` succeeded with, or `undefined` when it did not. */
export const outputOf = (
  batch: Batch | undefined,
  { stepId, attempt }: { stepId: string; attempt: number },
): unknown => {
  const ran = batch?.steps.get(stepId)?.attempts.get(attempt);
  return ran?.phase === 'finished' && ran.outcome.kind === 'succeeded'
    ? ran.outcome.output
    : undefined;
};

/**
 * Whether the orders of attempt `ref` wait for a person: a stocktake's walk-through's plan, or a
 * panel's answer. A walk-through's batch recorded a stocktake as a batch of the attempt's recipe,
 * or its out doc has the walk-through's decisions, which no other plan has: the second holds a
 * walk-through whose batch has no record, so its orders are never filed ready.
 */
export const isHeld = (state: State, ref: AttemptRef): boolean => {
  const output = outputOf(state.batches.get(ref.batchId), ref);
  return (
    recordedStocktake(state, ref.batchId, attemptRecipeOf(state, ref)) !== undefined ||
    Decided.safeParse(output).success ||
    panelPlanOf(output) !== undefined
  );
};

/** An out doc with a walk-through's decision on each finding. */
const Decided = z.looseObject({ decisions: z.array(z.unknown()) });

/**
 * `plan` as everything that reads it must show it: a stocktake's orders all not ready, as their
 * issues are, so the plan comment and the order's status say a person must act.
 */
export const asHeld = (state: State, ref: AttemptRef, plan: PlanReport): PlanReport =>
  isHeld(state, ref) ? { ...plan, subOrders: plan.subOrders.map((each) => heldEntry(each)) } : plan;

/** Whether attempt `attempt` of `stepId` is a human gate's, which waits for a go, not a plan. */
export const atGate = (batch: Batch, ref: { stepId: string; attempt: number }): boolean =>
  isDeepStrictEqual(outputOf(batch, ref), GATE_OUTPUT);

/** `batch`'s approval when it signed off a plan; none for a human gate's go or a pilot's scope. */
export const planApproval = (batch: Batch): Batch['approval'] => {
  const { approval } = batch;
  return approval === undefined || atGate(batch, approval) || scopeAt(batch, approval) !== undefined
    ? undefined
    : approval;
};

/** A sub-issue the ledger has for an approved plan's entry `id`. */
export interface OpenedSubIssue {
  id: string;
  number: number;
}

/** What the ledger keeps of an opened issue: its number, and the tracker's handle for links. */
export const OpenedIssue = z.strictObject({
  number: z.int().positive(),
  id: z.int().positive(),
});
export type OpenedIssue = z.infer<typeof OpenedIssue>;

/** The effect that opens the issue of entry `id`. */
export const issueKey = (batchId: string, id: string): BatchEffectKey => ({
  batchId,
  effect: `plan.${id}.issue`,
});
/** The effect that adds the issue of entry `id` under its order. */
export const parentKey = (batchId: string, id: string): BatchEffectKey => ({
  batchId,
  effect: `plan.${id}.parent`,
});
/** The effect that marks the issue of entry `id` blocked by that of entry `on`. */
export const linkKey = (batchId: string, id: string, on: string): BatchEffectKey => ({
  batchId,
  effect: `plan.${id}.blocked-by.${on}`,
});

/**
 * What a sub-order's `"testFirst": false` does, as its plan entry and its sub-issue say it after
 * "test-first off".
 */
export const SKIPS_TEST_FIRST = "so its batch skips its recipe's test-first steps";

/**
 * The plan an approval signed off: the out doc of the attempt it names, whose digest the guard
 * checked at approve; undefined for a batch without an approval.
 */
export const approvedPlan = (
  batch: Batch,
): { stepId: string; attempt: number; plan: PlanReport } | undefined => {
  const { approval } = batch;
  if (approval === undefined) return undefined;
  const { stepId, attempt } = approval;
  const plan = planOf(outputOf(batch, approval));
  return plan === undefined ? undefined : { stepId, attempt, plan };
};

/** The issue the ledger recorded for `key`, or undefined; throws for a result that is none. */
export const openedIssue = (state: State, key: BatchEffectKey): OpenedIssue | undefined => {
  const text = effectKey.encode(key);
  if (!state.effects.has(text)) return undefined;
  const read = OpenedIssue.safeParse(state.effects.get(text));
  if (!read.success) throw new Error(`The ledger's ${text} is not an opened issue`);
  return read.data;
};

/** The sub-issues the ledger has of the plan `batchId` approved, in the plan's order. */
export const openedSubIssues = (state: State, batchId: string): OpenedSubIssue[] => {
  const batch = state.batches.get(batchId);
  const approved = batch === undefined ? undefined : approvedPlan(batch);
  if (approved === undefined) return [];
  return approved.plan.subOrders.flatMap(({ id }) => {
    const opened = openedIssue(state, issueKey(batchId, id));
    return opened === undefined ? [] : [{ id, number: opened.number }];
  });
};

/** The numbers of every sub-issue of the plan `batchId` approved, once all are opened; else undefined. */
export const allSubIssues = (state: State, batchId: string): number[] | undefined => {
  const batch = state.batches.get(batchId);
  const approved = batch === undefined ? undefined : approvedPlan(batch);
  const opened = openedSubIssues(state, batchId);
  if (approved === undefined || opened.length < approved.plan.subOrders.length) return undefined;
  return opened.map(({ number }) => number);
};
