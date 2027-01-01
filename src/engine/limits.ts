// The limits on what the intake starts, beside the Brewery's `concurrency`: a recipe's
// `concurrency` and the Brewery's open-order limit (docs/design/intake/limits.md). Pure: a
// function of the folded state, the pass's listing of the Brewery's issues and the limits, so a
// restart holds the same. An issue "blocked by" an open issue on GitHub is a hold too, but the
// intake reads its links.

import type { Origin } from '../schemas/events.ts';
import { breweryIssueOf, orderRefOf } from './claim-order-of.ts';
import { orderName } from './claim-orders.ts';
import {
  type Batch,
  deadlineHeld,
  hasRunningAttempt,
  mapEntryKey,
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
import { type Asked, type Recipes, recipeVersion } from './recipes.ts';
import { ownRepoOf } from './repository-of.ts';
import { askedFor, askedOf, type Repositories } from './shelf.ts';

/** Three orders planned or built at once, by default (decided by the maintainer, 2026-10-26). */
export const DEFAULT_OPEN_ORDERS = 3;

/** What holds what the intake starts, besides the Brewery's free capacity. */
export interface Limits {
  /** How many orders may be open at once: `openOrders` in foedrum.jsonc. */
  openOrders: number;
  /** The `concurrency` of the recipe called `name`, or undefined when it has none. */
  recipe(name: string, asked?: Asked): number | undefined;
  /** Whose file the recipe `name` is, as asked; absent where no versions are told apart. */
  origin?(name: string, asked: Asked): Origin | undefined;
  /** Whether the own files of `repo` count for a new choice there; absent where none do. */
  counts?(repo: string): boolean;
  /** The Brewery's repositories, by which a batch's own is told. */
  repositories?: Repositories;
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
  origin: (name, asked) => recipes.origin?.(name, asked),
  counts: (repo) => recipes.projectFiles?.(repo) === true,
  repositories,
});

/**
 * What one `concurrency` counts apart: the batches on one version of a recipe file, a project's
 * own those of its repository alone. A choice that recorded no version counts by its name.
 */
const versionKey = (
  recipe: string,
  origin: Origin | undefined,
  repo: string | undefined,
): string =>
  origin === undefined
    ? recipe
    : mapEntryKey(
        origin === 'project' ? (repo ?? '') : '',
        `${origin}/${recipeVersion(recipe).name}`,
      );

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

/** Whether a limit can hold now: a recipe's holds by its Ordered and Brewing batches. */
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

/** The batches Brewing on each version of a recipe, in the order they were ordered. */
const brewingByRecipe = (
  state: State,
  { repositories = [] }: Limits,
): Map<string, { name: string; ids: string[] }> => {
  const brewing = new Map<string, { name: string; ids: string[] }>();
  for (const batch of state.batches.values()) {
    const name = batch.recipe?.name;
    if (batch.lane.kind !== 'brewing' || name === undefined) continue;
    const { repo } = askedFor(repositories, ownRepoOf(state, batch.id));
    const key = versionKey(name, batch.recipeOrigin, repo);
    const found = brewing.get(key) ?? { name, ids: [] };
    found.ids.push(batch.id);
    brewing.set(key, found);
  }
  return brewing;
};

/** The recipe each issue `listed` names, by its one label. */
const labelledBy = (listed: readonly TargetIssue[]) => {
  const labels = new Map(listed.map((found) => [found.number, found.labels]));
  return (issue: number | undefined): string | undefined =>
    issue === undefined ? undefined : oneRecipe(labels.get(issue) ?? []);
};

/** The Ordered batches that the pass will route by their Brewery issue's label, each with it. */
const orderedByLabel = (state: State, listed: readonly TargetIssue[]) => {
  const recipeOf = labelledBy(listed);
  return [...state.batches.values()].flatMap((batch) => {
    if (batch.lane.kind !== 'ordered') return [];
    const name = recipeOf(breweryIssueOf(state, batch));
    return name === undefined ? [] : [{ batch, name }];
  });
};

/**
 * The repositories whose own files say which version a recipe of the walk's is: those of its
 * sub-orders and Ordered batches with a recipe label, where their files count. Their base is to be
 * read before the tally.
 */
export const reposToRead = (
  state: State,
  listed: readonly TargetIssue[],
  queue: readonly QueuedOrder[],
  { repositories = [], counts }: Limits,
): readonly string[] => {
  const recipeOf = labelledBy(listed);
  const repos = [
    ...queue.flatMap(({ subOrder }) =>
      subOrder === undefined || recipeOf(subOrder.issue) === undefined
        ? []
        : [state.subOrders.get(subOrder.issue)?.repo],
    ),
    ...orderedByLabel(state, listed).map(({ batch }) => ownRepoOf(state, batch.id)),
  ].map((repo) => askedFor(repositories, repo).repo);
  return [...new Set(repos)].filter(
    (repo): repo is string => repo !== undefined && counts?.(repo) === true,
  );
};

/**
 * A tally of what is open and brewing now; `listed`: the Brewery's issues read in this pass. A
 * recipe counts its batches Brewing and the Ordered ones the pass will route to it, by their
 * Brewery issue's one label as listed, as the Brewery's `concurrency` counts both, each version of
 * it apart. `commits`: the base read of each repository of `reposToRead`.
 */
export const startTally = (
  state: State,
  listed: readonly TargetIssue[],
  limits: Limits,
  commits: ReadonlyMap<string, string> = new Map(),
): StartTally => {
  const recipeOf = labelledBy(listed);
  /** The version of the recipe `name` an order of `repo` takes, and what its limit is asked with. */
  const versionAt = (name: string, repo: string | undefined) => {
    const asked = askedFor(limits.repositories ?? [], repo);
    const commit = asked.repo === undefined ? undefined : commits.get(asked.repo);
    const at = commit === undefined ? asked : { ...asked, commit };
    return { at, key: versionKey(name, limits.origin?.(name, at), at.repo) };
  };
  const counts = new Map(
    [...brewingByRecipe(state, limits)].map(([key, { ids }]) => [key, ids.length]),
  );
  for (const { batch, name } of orderedByLabel(state, listed)) {
    const { key } = versionAt(name, ownRepoOf(state, batch.id));
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const counted = new Set(openOrders(state, limits.openOrders).keys());
  const continued = state.pauses.continued ?? [];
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
      if (name !== undefined) {
        // Asked with the sub-order's repository; any other entry has none of its own yet.
        const { at, key } = versionAt(name, subOrderOf(entry)?.repo);
        const limit = limits.recipe(name, at);
        if (limit !== undefined && (counts.get(key) ?? 0) >= limit) {
          return { kind: 'recipe', recipe: name, limit };
        }
      }
      // A new order waits at the limit. A part of an order helps finish it and does not, unless a
      // person continued that order and it has no slot.
      const key = orderKey(entry.order);
      const queues = entry.subOrder === undefined || continued.includes(key);
      if (queues && !counted.has(key) && counted.size >= limits.openOrders) {
        return { kind: 'open_orders', limit: limits.openOrders };
      }
      return undefined;
    },
    start: (entry) => {
      const name = entryRecipe(entry);
      if (name !== undefined) {
        const { key } = versionAt(name, subOrderOf(entry)?.repo);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      counted.add(orderKey(entry.order));
    },
  };
};

/**
 * What holds the route of an Ordered batch to `recipe`: the batches Brewing on the version `asked`
 * takes, at its limit.
 */
export const routeHold = (
  state: State,
  recipe: string,
  limits: Limits,
  asked: Asked,
): Hold | undefined => {
  const limit = limits.recipe(recipe, asked);
  if (limit === undefined) return undefined;
  const key = versionKey(recipe, limits.origin?.(recipe, asked), asked.repo);
  const brewing = brewingByRecipe(state, limits).get(key)?.ids.length ?? 0;
  return brewing >= limit ? { kind: 'recipe', recipe, limit } : undefined;
};

/** Why a hold holds, in one line. */
export const holdText = (hold: Hold): string => {
  switch (hold.kind) {
    case 'recipe':
      return `recipe ${hold.recipe} brews its ${hold.limit} at once (concurrency)`;
    case 'open_orders':
      return `${hold.limit} ${hold.limit === 1 ? 'order is' : 'orders are'} open, the Brewery's openOrders`;
    case 'blocked':
      return `blocked by ${hold.by.map(({ link, state }) => `${link} (${state})`).join(', ')}`;
    default: {
      const unhandled: never = hold;
      throw new Error(`Unhandled hold ${JSON.stringify(unhandled)}`);
    }
  }
};

/** The batch whose files say each version's limit in `limitLines`: the first Brewing on it. */
export const askingBatches = (state: State, limits: Limits): string[] =>
  [...brewingByRecipe(state, limits).values()].flatMap(({ ids }) => ids.slice(0, 1));

/**
 * The lines `foedrum status` prints above the board: each limit that holds now, by the store and the
 * recipes, fetching nothing. A recipe counts only its batches Brewing, since its Ordered ones'
 * labels are on GitHub.
 */
export const limitLines = (state: State, limits: Limits): string[] => {
  const lines: string[] = [];
  for (const { name, ids } of brewingByRecipe(state, limits).values()) {
    // Asked as its first batch asks: each batch of a version takes the same file.
    const [first = ''] = ids;
    const asked = askedOf(state, first, limits.repositories);
    const limit = limits.recipe(name, asked);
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
  return lines;
};
