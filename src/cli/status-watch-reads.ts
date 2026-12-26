// What `foedrum status --watch` keeps from one board to the next: the
// state it folded, so a board folds only the events after the last it read, and the Brewery's files,
// read once for the watch, so a board reads no file.

import type { CheckSlots } from '../engine/check-slots.ts';
import type { EventStore } from '../engine/event-store.ts';
import { emptyState, fold, type State } from '../engine/fold.ts';
import type { StepBrewers } from '../engine/recipe-files.ts';
import type { Recipes } from '../engine/recipes.ts';
import { configuredRepositories } from '../engine/shelf.ts';
import type { BreweryConfig } from '../schemas/brewery-config.ts';
import { mutatesIn } from './attempt-brewers.ts';
import { breweryCheckSlots } from './commands.ts';

/**
 * The state of `store`, kept from one read to the next: each read folds the events after the last
 * one the state holds, and folds again from the first when events were taken away since, by a forget
 * of this connection or another's (rack's). A read that fails leaves the state as it was. It starts
 * from `from`, the `count` events up to `lastId` already folded, or from the first event.
 */
export const boardState = (
  store: EventStore,
  from?: { state: State; lastId: number; count: number },
): (() => State) => {
  const none = { state: emptyState, lastId: 0, count: 0 };
  let folded = from ?? none;
  return () => {
    // Fewer events up to the last one folded than were folded: a forget took some away.
    if (store.eventCount(folded.lastId) !== folded.count) folded = none;
    const stored = store.eventsAfter(folded.lastId);
    const last = stored.at(-1);
    if (last === undefined) return folded.state;
    folded = {
      state: fold(
        stored.map(({ event }) => event),
        folded.state,
      ),
      lastId: last.id,
      count: folded.count + stored.length,
    };
    return folded.state;
  };
};

/** What the board reads of the Brewery to count the check slots. */
export interface BoardSlotReads {
  /** foedrum.jsonc, read once for the watch. */
  config: () => BreweryConfig;
  /** The Brewery's recipes, read once for the watch. */
  recipes: () => Recipes;
  /** The Brewery's brewers, of which the Brett steps take a check slot, read once for the watch. */
  brewers: () => StepBrewers;
  /** The work root, found from the Brewery's files once for the watch; none when they name none. */
  workRoot: () => string | undefined;
  /** The cap the running serve recorded, read at each board so a serve started during the watch counts. */
  servedCheckConcurrency: (workRoot: string | undefined) => number | 'none' | undefined;
  /** How many brewer test runs hold a check slot in the work root, read at each board. */
  testRunsHeld?: (workRoot: string | undefined) => number;
  now: () => Date;
}

/** `read`, called the first time it is asked and not again once it answered. */
export const once = <T>(read: () => T): (() => T) => {
  let answer: { value: T } | undefined;
  return () => {
    answer ??= { value: read() };
    return answer.value;
  };
};

/**
 * The check slots of each board, as `breweryCheckSlots` counts them, from the Brewery's
 * files as the watch first read them.
 */
export const boardSlots = (
  reads: BoardSlotReads,
): ((boards: { state: State; leased: ReadonlySet<string> }) => CheckSlots | undefined) => {
  const brewers = once(reads.brewers);
  const workRoot = once(reads.workRoot);
  const { testRunsHeld } = reads;
  const config = once(reads.config);
  const counted = {
    config,
    recipes: once(reads.recipes),
    now: reads.now,
    takesCheckSlot: (state: State) =>
      mutatesIn(() => state, brewers(), configuredRepositories(config())),
    servedCheckConcurrency: () => reads.servedCheckConcurrency(workRoot()),
    ...(testRunsHeld === undefined ? {} : { testRunsHeld: () => testRunsHeld(workRoot()) }),
  };
  return (boards) => breweryCheckSlots(counted, boards);
};
