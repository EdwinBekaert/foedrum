// What an approved plan waits for (`foedrum approve --blocked-by`): the ledger keys of its links to
// each awaited issue, and which of those issues the ledger does not know to have let go
// (docs/design/intake/work-breakdown.md).

import type { PlanBlocker } from '../schemas/events.ts';
import type { BatchEffectKey } from '../schemas/store.ts';
import { z } from '../schemas/zod.ts';
import { approvedPlan } from './approved-plan.ts';
import { effectKey } from './effect-key.ts';
import type { Batch, State } from './fold.ts';

const named = ({ repo, issue }: PlanBlocker): string => `${repo?.toLowerCase() ?? ''}#${issue}`;

/** The effect that marks the issue of entry `id` blocked by the awaited `blocker`. */
export const waitKey = (batchId: string, id: string, blocker: PlanBlocker): BatchEffectKey => ({
  batchId,
  effect: `plan.${id}.waits-for.${named(blocker)}`,
});

/** The intake's record that `blocker` holds no sub-order of the plan any more. */
export const freedKey = (batchId: string, blocker: PlanBlocker): BatchEffectKey => ({
  batchId,
  effect: `waits.freed.${named(blocker)}`,
});

/** What the ledger keeps of a link to an awaited issue: whether that issue was open then. */
export const WaitLink = z.strictObject({ open: z.boolean() });

/**
 * The issues the approved plan of `batch` still waits for, as far as the ledger knows: none once a
 * sub-order of it started.
 */
export const planWaits = (state: State, batch: Batch): readonly PlanBlocker[] => {
  const blockers = batch.approval?.blockedBy ?? [];
  if (blockers.length === 0) return [];
  const started = [...state.subOrders.values()].some(
    ({ plan, batchIds }) => plan?.batchId === batch.id && batchIds.length > 0,
  );
  if (started) return [];
  const entries = approvedPlan(batch)?.plan.subOrders ?? [];
  const linkedClosed = (blocker: PlanBlocker): boolean =>
    entries.some(({ id }) => {
      const result = state.effects.get(effectKey.encode(waitKey(batch.id, id, blocker)));
      return WaitLink.safeParse(result).data?.open === false;
    });
  return blockers.filter(
    (blocker) =>
      !state.effects.has(effectKey.encode(freedKey(batch.id, blocker))) && !linkedClosed(blocker),
  );
};

/** `web#12`, or `#7` for a Brewery issue: as a person names the awaited issue. */
export const blockerName = ({ alias, issue }: PlanBlocker): string => `${alias ?? ''}#${issue}`;

/** `waits for web#12, #7`, as the lines that say a plan's wait word it. */
export const waitsFor = (blockers: readonly PlanBlocker[]): string =>
  `waits for ${blockers.map(blockerName).join(', ')}`;
