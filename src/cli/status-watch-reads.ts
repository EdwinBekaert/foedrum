// What `foedrum status --watch` keeps from one board to the next (ADR 1523, amending ADR 0188): the
// state it folded, so a board folds only the events after the last it read, and the Brewery's files,
// read once for the watch, so a board reads no file.

import type { CheckSlots } from '../engine/check-slots.ts';
import type { EventStore } from '../engine/event-store.ts';
import type { State } from '../engine/fold.ts';
import type { StepBrewers } from '../engine/recipe-files.ts';
import type { Recipes } from '../engine/recipes.ts';
import type { BreweryConfig } from '../schemas/brewery-config.ts';

/**
 * The state of `store`, kept from one read to the next: each read folds the events after the last
 * one the state holds, and folds again from the first when events were taken away since, by a forget
 * of this connection or another's (rack's, ADR 0383). A read that fails leaves the state as it was.
 */
export const boardState = (_store: EventStore): (() => State) => {
  throw new Error('not implemented');
};

/** What the board reads of the Brewery to count the check slots. */
export interface BoardSlotReads {
  /** foedrum.jsonc, read once for the watch. */
  config: () => BreweryConfig;
  /** The Brewery's recipes, read once for the watch. */
  recipes: () => Recipes;
  /** The Brewery's brewers, of which the Brett steps take a check slot (ADR 1399), read once for the watch. */
  brewers: () => StepBrewers;
  /** The cap the running serve recorded, read at each board so a serve started during the watch counts. */
  servedCheckConcurrency: () => number | undefined;
  now: () => Date;
}

/**
 * The check slots of each board, as `breweryCheckSlots` counts them (ADR 1399), from the Brewery's
 * files as the watch first read them.
 */
export const boardSlots = (
  _reads: BoardSlotReads,
): ((boards: { state: State; leased: ReadonlySet<string> }) => CheckSlots | undefined) => {
  throw new Error('not implemented');
};
