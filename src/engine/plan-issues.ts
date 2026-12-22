// An approved plan as Brewery sub-issues: the driver's effects that open each sub-order's issue,
// add it under its order and link it to what blocks it, each through the ledger and found before
// it is applied, and the `order.decomposed` that follows the last of them
// (docs/design/intake/work-breakdown.md).

import type { Event } from '../schemas/events.ts';
import { isPersons, type PlannedSubOrder } from '../schemas/plan.ts';
import { effectMarker } from './claim-effects.ts';
import { breweryIssueOf } from './claim-order-of.ts';
import { code } from './comment-text.ts';
import type { RecordedEvent } from './decide.ts';
import type { DriverEffects } from './driver.ts';
import { effectKey } from './effect-key.ts';
import type { EffectTarget } from './effects.ts';
import type { Batch, State } from './fold.ts';
import { withoutSecrets } from './out-doc-text.ts';
import { plainWhole } from './plain-within.ts';
import {
  approvedPlan,
  asHeld,
  doneWhenLines,
  isHeld,
  issueKey,
  linkKey,
  OpenedIssue,
  openedIssue,
  parentKey,
  SKIPS_TEST_FIRST,
} from './plan-applied.ts';
import { plain } from './status-comment.ts';
import type { SubIssues } from './sub-issues.ts';

export { heldEntry, openedSubIssues } from './plan-applied.ts';

/** The label of a sub-order the plan marked not ready: the intake leaves it to a person. */
export const NEEDS_REFINEMENT = 'needs-refinement';

/**
 * The label every sub-issue opens with, so the intake never reads it as an order of its own, also
 * before `order.decomposed` names it.
 */
export const SUB_ORDER = 'foedrum:sub-order';

export interface PlanIssueEffectsOptions {
  /** The Brewery's issues and their links. */
  subIssues: SubIssues;
  /** How long one effect may take; the driver's default when left out (`DriverEffects`). */
  deadlineMs?: number;
}

/**
 * What an approved, not yet decomposed order's batch applies, or undefined: the Brewery issue the
 * sub-issues open under is the batch's own, or a claimed batch's once the ledger records it.
 */
const applying = (state: State, batchId: string) => {
  const batch = state.batches.get(batchId);
  // One breakdown per approval.
  if (batch === undefined || batch.decomposed === true) return;
  const order = breweryIssueOf(state, batch);
  // Sub-orders are Brewery issues of a Brewery order.
  if (order === undefined || state.subOrders.has(order)) return;
  const approved = approvedPlan(batch);
  return approved === undefined ? undefined : { batch, order, ...approved };
};

/**
 * The id a sub-order's new ADR takes: the issue its batch brews, the claimed target
 * issue or the Brewery order, in four digits at least, and a letter by its place in the plan; none
 * past the 26th, which has no letter left.
 */
const adrIdOf = (batch: Batch, place: number): string | undefined =>
  place < 26
    ? `${String(batch.issue).padStart(4, '0')}${String.fromCharCode(97 + place)}`
    : undefined;

/** A person's entry waits for the Brewery issue `number`, in the way its `kind` says. */
interface Wait {
  number: number;
  kind: PlannedSubOrder['dependencies'][number]['kind'];
}

const WAITS: Record<Wait['kind'], string> = {
  code: 'start once its pull request has merged',
  release: 'start once its repository has released',
  branch: 'push to the branch of its pull request, before it merges',
};

/**
 * The sub-issue's text: what it builds, when it is done, why its recipe, its ADR id and its order;
 * for a person's entry, also each issue it waits for.
 */
export const bodyOf = (
  batch: Batch,
  order: number,
  stepId: string,
  subOrder: PlannedSubOrder,
  place: number,
  waits: readonly Wait[] = [],
): string => {
  const told = (text: string): string => plainWhole(withoutSecrets(text, stepId, () => false));
  const { id, repo, size, doneWhen, recipe, why } = subOrder;
  const adrId = adrIdOf(batch, place);
  // No brewer builds a person's entry: it names no recipe and no ADR id.
  if (isPersons(subOrder)) {
    return [
      `Entry ${code(id)} of #${order}, from the plan of batch ${code(batch.id)}, for a person.`,
      '',
      `- Changes in ${plain(repo)}: ${told(size.mechanism)}, about ${size.lines} lines`,
      ...doneWhenLines(doneWhen, told),
      `- Why a person: no brewer may change a file under ${code('.claude/')}, so no batch brews this entry`,
      ...waits.map(({ number, kind }) => `- Blocked by #${number}: ${WAITS[kind]}`),
    ].join('\n');
  }
  return [
    `Sub-order ${code(id)} of #${order}, from the plan of batch ${code(batch.id)}.`,
    '',
    `- Builds in ${plain(repo)}: ${told(size.mechanism)}, about ${size.lines} lines`,
    ...doneWhenLines(doneWhen, told),
    `- Recipe ${code(recipe)}: ${told(why)}`,
    ...(subOrder.testFirst === false
      ? [`- Test-first off, ${SKIPS_TEST_FIRST}: ${told(subOrder.testFirstOff ?? '')}`]
      : []),
    ...(subOrder.ready ? [] : [`- Not ready: ${told(subOrder.refinement ?? '')}`]),
    ...(adrId === undefined
      ? []
      : [
          `- ADR id ${code(adrId)}: a new record of this sub-order is ${code(`docs/adr/${adrId}-<slug>.md`)}, titled ${code(`# ${adrId}. <title>`)}`,
        ]),
  ].join('\n');
};

/** A link found in its list first, added when it is not, and read again when the add is refused. */
const listedTarget = (
  holds: (signal?: AbortSignal) => Promise<boolean>,
  add: (signal?: AbortSignal) => Promise<void>,
): EffectTarget => ({
  find: async (_key, signal) => ((await holds(signal)) ? { result: null } : undefined),
  apply: async (_key, signal) => {
    try {
      await add(signal);
    } catch (error) {
      // A repeat answers a refusal (422 on GitHub), and the list shows it (trackers.md).
      if (!(await holds(signal))) throw error;
    }
    return null;
  },
});

/**
 * The effects that apply the plan an approval signed off, for the driver, in their order: each
 * sub-order's issue, then its place under the order once that issue is in the ledger, then each
 * "blocked by" link once both its issues are; and `order.decomposed` once all are.
 */
export const planIssueEffects = (options: PlanIssueEffectsOptions): DriverEffects => {
  const { subIssues, deadlineMs } = options;
  const targets = new Map<string, EffectTarget>();
  const issueTarget = (
    batch: Batch,
    order: number,
    stepId: string,
    subOrder: PlannedSubOrder,
    place: number,
    waits: readonly Wait[],
    held: boolean,
  ): EffectTarget => ({
    find: async (key, signal) => {
      const found = await subIssues.findIssue(effectMarker(key), signal, batch.orderedAt);
      return found === undefined ? undefined : { result: OpenedIssue.parse(found) };
    },
    apply: async (key, signal) => {
      const recipe = `recipe:${subOrder.recipe}`;
      // A person's entry opens with no label, so the intake never reads it. A held one has no
      // recipe label either: its person adds it once they have refined the order.
      const labels = isPersons(subOrder)
        ? []
        : held
          ? [SUB_ORDER, NEEDS_REFINEMENT]
          : [SUB_ORDER, recipe, ...(subOrder.ready ? [] : [NEEDS_REFINEMENT])];
      const title = withoutSecrets(subOrder.title, stepId, () => false);
      const body = `${bodyOf(batch, order, stepId, subOrder, place, waits)}\n\n${effectMarker(key)}`;
      return OpenedIssue.parse(await subIssues.openIssue(title, body, labels, signal));
    },
  });
  const parentTarget = (order: number, child: OpenedIssue): EffectTarget =>
    listedTarget(
      async (signal) =>
        (await subIssues.subIssues(order, signal)).some(({ number }) => number === child.number),
      (signal) => subIssues.addSubIssue(order, child.id, signal),
    );
  const linkTarget = (blocked: OpenedIssue, blocker: OpenedIssue): EffectTarget =>
    listedTarget(
      async (signal) =>
        (await subIssues.blockedBy(blocked.number, signal)).some(
          ({ number }) => number === blocker.number,
        ),
      (signal) => subIssues.addBlockedBy(blocked.number, blocker.id, signal),
    );
  const targetOf = (key: string): EffectTarget => {
    const target = targets.get(key);
    if (target === undefined) throw new Error(`No plan effect ${key} is due`);
    return target;
  };

  /** Every key of the plan whose issues are in the ledger, its issues first. */
  const keysOf = (state: State, batchId: string) => {
    const applied = applying(state, batchId);
    if (applied === undefined) return undefined;
    const { batch, order, stepId, attempt } = applied;
    // A stocktake's walk-through plans orders for a person to refine before anything brews them.
    const ref = { batchId, stepId, attempt };
    const held = isHeld(state, ref);
    const plan = asHeld(state, ref, applied.plan);
    const issues = new Map(
      plan.subOrders.map(({ id }) => [id, openedIssue(state, issueKey(batchId, id))]),
    );
    const due: { key: ReturnType<typeof issueKey>; target: () => EffectTarget }[] = [];
    for (const [place, subOrder] of plan.subOrders.entries()) {
      const waits = subOrder.dependencies.flatMap(({ on, kind }) => {
        const blocker = issues.get(on);
        return blocker === undefined ? [] : [{ number: blocker.number, kind }];
      });
      // A person's entry names the issues it waits for, so it opens after them.
      if (isPersons(subOrder) && waits.length < subOrder.dependencies.length) continue;
      due.push({
        key: issueKey(batchId, subOrder.id),
        target: () => issueTarget(batch, order, stepId, subOrder, place, waits, held),
      });
    }
    for (const { id } of plan.subOrders) {
      const child = issues.get(id);
      if (child === undefined) continue;
      due.push({ key: parentKey(batchId, id), target: () => parentTarget(order, child) });
    }
    for (const { id, dependencies } of plan.subOrders) {
      for (const { on } of dependencies) {
        const blocked = issues.get(id);
        const blocker = issues.get(on);
        if (blocked === undefined || blocker === undefined) continue;
        due.push({ key: linkKey(batchId, id, on), target: () => linkTarget(blocked, blocker) });
      }
    }
    return { applied, issues, due };
  };

  return {
    due: (state, batchId) => {
      const keys = keysOf(state, batchId);
      if (keys === undefined) return [];
      for (const { key, target } of keys.due) targets.set(effectKey.encode(key), target());
      return keys.due.map(({ key }) => key);
    },
    target: {
      find: (key, signal) => targetOf(key).find(key, signal),
      apply: (key, signal) => targetOf(key).apply(key, signal),
    },
    recorded: (state, batchId): RecordedEvent[] => {
      const keys = keysOf(state, batchId);
      if (keys === undefined) return [];
      const { applied, issues, due } = keys;
      const { plan, stepId, attempt } = applied;
      // An issue key is due from the start, except a person's entry's, which is due once the issues
      // it waits for are recorded; a parent and its links are due once their issues are. A key not
      // yet in the ledger is the only sign that something is left: while the entry's key is not due,
      // a blocker's is due and unrecorded.
      if (due.some(({ key }) => !state.effects.has(effectKey.encode(key)))) {
        return [];
      }
      const number = (id: string): number => {
        const opened = issues.get(id);
        if (opened === undefined) throw new Error(`The plan of ${batchId} has no issue for ${id}`);
        return opened.number;
      };
      const event: Extract<Event, { type: 'order.decomposed' }> = {
        type: 'order.decomposed',
        batchId,
        subOrders: plan.subOrders.map(({ id, repo, touches }) => ({
          issue: number(id),
          repo,
          touches: touches.map(({ path }) => path),
          entry: id,
        })),
        dependencies: plan.subOrders.flatMap(({ id, dependencies }) =>
          dependencies.map(({ on, kind }) => ({
            subOrder: number(id),
            blockedBy: number(on),
            kind,
          })),
        ),
        plan: { stepId, attempt },
      };
      return [event];
    },
    ...(deadlineMs === undefined ? {} : { deadlineMs }),
  };
};
