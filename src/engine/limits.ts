// The limits on what the intake starts, beside the Brewery's `concurrency`: a recipe's
// `concurrency`, the Brewery's open-order limit, and the touches limit: a sub-order whose `touches`
// overlap those of one that is Ordered or Brewing waits (docs/design/intake/limits.md). Pure: a
// function of the folded state, the pass's listing of the Brewery's issues and the limits, so a
// restart holds the same. An issue "blocked by" an open issue on GitHub is a hold too, but the
// intake reads its links.

import { breweryIssueOf, orderRefOf } from './claim-order-of.ts';
import { orderName } from './claim-orders.ts';
import {
  type Batch,
  deadlineHeld,
  hasRunningAttempt,
  orderKey,
  orderOfBatch,
  pauseOf,
  runningAttempt,
  type State,
  type SubOrder,
} from './fold.ts';
import type { TargetIssue } from './issue-claims.ts';
import type { QueuedOrder } from './ranks.ts';
import { mergedOf, readySubOrders } from './ready-set.ts';
import { recipeLabels } from './recipe-labels.ts';
import type { Asked, Recipes } from './recipes.ts';
import { askedFor, type Repositories } from './shelf.ts';
import { sameRepo } from './task-tree.ts';

/** Three orders planned or built at once, by default (decided by the maintainer, 2026-10-26). */
export const DEFAULT_OPEN_ORDERS = 3;

/** What holds what the intake starts, besides the Brewery's free capacity. */
export interface Limits {
  /** How many orders may be open at once: `openOrders` in foedrum.jsonc. */
  openOrders: number;
  /** The `concurrency` of the recipe called `name`, or undefined when it has none. */
  recipe(name: string, asked?: Asked): number | undefined;
}

/** A link that holds an issue: `#3` in its own repository, `owner/name#3` else. */
export interface HoldingLink {
  link: string;
  state: 'open' | 'dropped';
}

/** Why the intake does not start an entry of its queue now, or route a batch. */
export type Hold =
  | { kind: 'recipe'; recipe: string; limit: number }
  | { kind: 'open_orders'; limit: number }
  /** The sub-order `holder` is Ordered or Brewing, and its touches overlap the held sub-order's. */
  | { kind: 'touches'; holder: number }
  /** The issues it is "blocked by" on GitHub that hold it: open ones, and for a sub-order the dropped ones its plan names. */
  | { kind: 'blocked'; by: readonly HoldingLink[] };

/** The limits of `openOrders` and the recipes' own `concurrency`, in a Brewery of `repositories`. */
export const limitsOf = (
  openOrders: number,
  recipes: Recipes,
  repositories: Repositories = [],
): Limits => ({
  openOrders,
  recipe: (name, asked = askedFor(repositories)) => recipes.find(name, asked)?.concurrency,
});

const orderedOrBrewing = ({ lane }: Batch): boolean =>
  lane.kind === 'ordered' || lane.kind === 'brewing';

/**
 * Whether `batch` is being planned or built, which waiting for an evaluation issue is not. The lane
 * is asked first: a cancelled batch keeps its started attempt in the fold.
 */
const plannedOrBuilt = (batch: Batch): boolean => {
  if (!orderedOrBrewing(batch)) return false;
  const started = [...batch.steps.values()]
    .map(runningAttempt)
    .filter((attempt) => attempt?.phase === 'started');
  return started.length === 0 || !started.every(deadlineHeld);
};

/**
 * The orders, by `orderKey`, with a part that has no batch yet and could start by its plan's
 * dependencies and the merges and releases recorded.
 */
const withPartToStart = (state: State): Set<string> =>
  new Set(
    readySubOrders(state)
      // The ready set has checked the releases, not the `code` dependencies.
      .filter(
        ({ order, issue }) =>
          !state.orders
            .get(order)
            ?.dependencies.some(
              ({ subOrder, blockedBy }) =>
                subOrder === issue && mergedOf(state, blockedBy).length === 0,
            ),
      )
      .map(({ order }) => orderKey(orderRefOf(state, order))),
  );

/** Whether a limit can hold now: a recipe's and the touches limit hold by Ordered and Brewing batches. */
export const mayHold = (state: State): boolean =>
  [...state.batches.values()].some(orderedOrBrewing) || openOrders(state).size > 0;

/**
 * The orders that keep a slot of the open-order limit `limit`, and those that wait for one
 * by `orderKey`, each with its name as `foedrum status` gives it. An order keeps one while a batch
 * of it, its own or a sub-order's, is planned or built, unless a person's pause holds it and
 * nothing of it runs. An order that continued since, with nothing started yet, wants one also
 * while a part of it could start, and takes it only while the others leave one, in the order the
 * orders continued: the fold's, so a restart reads the same.
 */
const slots = (
  state: State,
  limit: number,
): { open: Map<string, string>; waiting: Map<string, string> } => {
  const keeping = new Map<string, string>();
  const continued = state.pauses.continued ?? [];
  const toStart = withPartToStart(state);
  const names = new Map<string, string>();
  // A claimed order holds the one slot its target issue's key names, never its Brewery issue's
  // number.
  for (const batch of state.batches.values()) {
    const order = orderOfBatch(state, batch);
    const key = orderKey(order);
    // The order's first batch names it: a claimed order's is the claim's own, never a part's. A
    // sub-order's batch is named by its order, a claimed batch as status names it.
    const name =
      names.get(key) ?? (order.repo === undefined ? `#${order.issue}` : orderName(state, batch));
    names.set(key, name);
    const held = pauseOf(state, batch) !== undefined && !hasRunningAttempt(batch);
    const wants = continued.includes(key) && toStart.has(key);
    if (wants || (plannedOrBuilt(batch) && !held)) keeping.set(key, name);
  }
  const open = new Map([...keeping].filter(([key]) => !continued.includes(key)));
  const waiting = new Map<string, string>();
  for (const key of continued) {
    const name = keeping.get(key);
    if (name === undefined) continue;
    (open.size < limit ? open : waiting).set(key, name);
  }
  return { open, waiting };
};

/**
 * The open orders, by `orderKey`, each with its name as `foedrum status` gives it, under
 * `limit` orders (no limit by default).
 */
export const openOrders = (state: State, limit = Number.POSITIVE_INFINITY): Map<string, string> =>
  slots(state, limit).open;

/** The orders that continued and wait for a slot of the limit `limit`, in the order they continued. */
export const waitingOrders = (state: State, limit: number): Map<string, string> =>
  slots(state, limit).waiting;

/** Whether the order of `batch` continued and waits for a slot of the limit `limit`. */
export const waitsForOpenSlot = (state: State, batch: Batch, limit: number): boolean =>
  waitingOrders(state, limit).has(orderKey(orderOfBatch(state, batch)));

/** Why an order waits for a slot, and what frees one: said by `foedrum status` and by `continue`. */
export const slotWaitText = (limit: number): string =>
  `${holdText({ kind: 'open_orders', limit })}; pausing another order frees one`;

// Without case, as a checkout on Windows or macOS reads paths: holding one too many only delays it.
const under = (path: string, folder: string): boolean => {
  const [lower, folderLower] = [path.toLowerCase(), folder.toLowerCase()];
  return lower === folderLower || lower.startsWith(`${folderLower}/`);
};

// Each sub-order writes its decision records under its own id, so two never write one.
const RECORDS = 'docs/adr';

/**
 * Whether two sub-orders share a path, or one a path under a folder the other touches. One without
 * `touches` overlaps none, and the decision records folder is no overlap.
 */
const overlap = (one: SubOrder, other: SubOrder): boolean =>
  sameRepo(one.repo, other.repo) &&
  (one.touches ?? [])
    .filter((a) => !under(a, RECORDS))
    .some((a) =>
      (other.touches ?? []).some((b) => !under(b, RECORDS) && (under(a, b) || under(b, a))),
    );

/**
 * The sub-orders that have a batch Ordered or Brewing, with that batch's id. An Ordered one counts,
 * as a recipe's concurrency counts it: its route may be held, and it brews once routed.
 */
const activeSubOrders = (state: State): { subOrder: SubOrder; batchId: string }[] =>
  [...state.subOrders.values()].flatMap((subOrder) => {
    const batchId = subOrder.batchIds.find((id) => {
      const batch = state.batches.get(id);
      return batch !== undefined && orderedOrBrewing(batch);
    });
    return batchId === undefined ? [] : [{ subOrder, batchId }];
  });

/** The one recipe an issue's labels name, or undefined for none or more than one. */
const oneRecipe = (labels: readonly string[]): string | undefined => {
  const names = recipeLabels(labels);
  return names.length === 1 ? names[0] : undefined;
};

/** What a walk of the queue started so far, and what holds its next entry. */
export interface StartTally {
  /** The limit that holds `entry` now, or undefined when it may start. */
  hold(entry: QueuedOrder): Hold | undefined;
  /** Counts `entry` as started. */
  start(entry: QueuedOrder): void;
}

/** Each recipe's batches Brewing, by name, in the order they were ordered. */
const brewingByRecipe = (state: State): Map<string, string[]> => {
  const brewing = new Map<string, string[]>();
  for (const batch of state.batches.values()) {
    const name = batch.recipe?.name;
    if (batch.lane.kind !== 'brewing' || name === undefined) continue;
    brewing.set(name, [...(brewing.get(name) ?? []), batch.id]);
  }
  return brewing;
};

/**
 * A tally of what is open and brewing now; `listed`: the Brewery's issues read in this pass. A
 * recipe counts its batches Brewing and the Ordered ones the pass will route to it, by their
 * Brewery issue's one label as listed, as the Brewery's `concurrency` counts both.
 */
export const startTally = (
  state: State,
  listed: readonly TargetIssue[],
  limits: Limits,
): StartTally => {
  const labels = new Map(listed.map((found) => [found.number, found.labels]));
  const recipeOf = (issue: number | undefined): string | undefined =>
    issue === undefined ? undefined : oneRecipe(labels.get(issue) ?? []);
  const counts = new Map([...brewingByRecipe(state)].map(([name, ids]) => [name, ids.length]));
  for (const batch of state.batches.values()) {
    if (batch.lane.kind !== 'ordered') continue;
    const name = recipeOf(breweryIssueOf(state, batch));
    if (name !== undefined) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const counted = new Set(openOrders(state, limits.openOrders).keys());
  const continued = state.pauses.continued ?? [];
  // The sub-orders that are Ordered or Brewing, or that this walk started.
  const active = activeSubOrders(state).map(({ subOrder }) => subOrder);
  const subOrderOf = ({ subOrder }: QueuedOrder): SubOrder | undefined =>
    subOrder === undefined ? undefined : state.subOrders.get(subOrder.issue);
  // A target issue's recipe is its Brewery issue's, which exists only once it is claimed; a
  // sub-order, of a claimed order too, is a Brewery issue with a recipe of its own.
  const entryRecipe = ({ order, subOrder }: QueuedOrder): string | undefined =>
    order.repo === undefined || subOrder !== undefined
      ? recipeOf(subOrder?.issue ?? order.issue)
      : undefined;
  return {
    hold: (entry) => {
      const name = entryRecipe(entry);
      // Asked with the sub-order's repository; any other entry has none of its own yet.
      const repo = subOrderOf(entry)?.repo;
      const limit =
        name === undefined
          ? undefined
          : limits.recipe(name, repo === undefined ? undefined : { repo });
      if (name !== undefined && limit !== undefined && (counts.get(name) ?? 0) >= limit) {
        return { kind: 'recipe', recipe: name, limit };
      }
      // A new order waits at the limit. A part of an order helps finish it and does not, unless a
      // person continued that order and it has no slot.
      const key = orderKey(entry.order);
      const queues = entry.subOrder === undefined || continued.includes(key);
      if (queues && !counted.has(key) && counted.size >= limits.openOrders) {
        return { kind: 'open_orders', limit: limits.openOrders };
      }
      const own = subOrderOf(entry);
      const holder = own === undefined ? undefined : active.find((other) => overlap(own, other));
      return holder === undefined ? undefined : { kind: 'touches', holder: holder.issue };
    },
    start: (entry) => {
      const name = entryRecipe(entry);
      if (name !== undefined) counts.set(name, (counts.get(name) ?? 0) + 1);
      counted.add(orderKey(entry.order));
      const own = subOrderOf(entry);
      if (own !== undefined) active.push(own);
    },
  };
};

/** What holds the route of an Ordered batch to `recipe`: its batches Brewing at its limit. */
export const routeHold = (
  state: State,
  recipe: string,
  limits: Limits,
  asked?: Asked,
): Hold | undefined => {
  const limit = limits.recipe(recipe, asked);
  const brewing = brewingByRecipe(state).get(recipe)?.length ?? 0;
  return limit !== undefined && brewing >= limit ? { kind: 'recipe', recipe, limit } : undefined;
};

/** Why a hold holds, in one line. */
export const holdText = (hold: Hold): string => {
  switch (hold.kind) {
    case 'recipe':
      return `recipe ${hold.recipe} brews its ${hold.limit} at once (concurrency)`;
    case 'open_orders':
      return `${hold.limit} ${hold.limit === 1 ? 'order is' : 'orders are'} open, the Brewery's openOrders`;
    case 'touches':
      return `its touches overlap sub-order #${hold.holder}'s, whose batch is ordered or brewing (touches)`;
    case 'blocked':
      return `blocked by ${hold.by.map(({ link, state }) => `${link} (${state})`).join(', ')}`;
    default: {
      const unhandled: never = hold;
      throw new Error(`Unhandled hold ${JSON.stringify(unhandled)}`);
    }
  }
};

/**
 * The lines `foedrum status` prints above the board: each limit that holds now, from the store
 * alone. A recipe counts only its batches Brewing, since its Ordered ones' labels are on GitHub.
 */
export const limitLines = (state: State, limits: Limits): string[] => {
  const lines: string[] = [];
  for (const [name, ids] of brewingByRecipe(state)) {
    const limit = limits.recipe(name);
    if (limit === undefined || ids.length < limit) continue;
    lines.push(
      `recipe ${name}: ${ids.length} of ${limit} at once (${ids.join(', ')}); its next orders wait`,
    );
  }
  const { open: holding, waiting } = slots(state, limits.openOrders);
  const open = [...holding.values()];
  if (open.length >= limits.openOrders) {
    lines.push(
      `open orders: ${open.length} of ${limits.openOrders} (${open.join(', ')}); new orders wait`,
    );
  }
  for (const name of waiting.values()) {
    lines.push(`${name} waits for a slot: ${slotWaitText(limits.openOrders)}`);
  }
  const active = activeSubOrders(state);
  for (const { issue } of readySubOrders(state)) {
    const own = state.subOrders.get(issue);
    const holder = own === undefined ? undefined : active.find((it) => overlap(own, it.subOrder));
    if (holder === undefined) continue;
    lines.push(
      `sub-order #${issue} waits for sub-order #${holder.subOrder.issue} (${holder.batchId}): their touches overlap`,
    );
  }
  return lines;
};
