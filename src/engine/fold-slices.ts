// A fold that gives the event loop back, so a timer (the mark a command draws while it reads the
// store) can turn while a long log is folded. The state it ends with is `fold`'s.

import { setImmediate } from 'node:timers/promises';
import type { Event } from '../schemas/events.ts';
import { emptyState, fold, type State } from './fold.ts';

/** Events folded between two turns of the event loop: about a tenth of a second on a large log. */
export const SLICE = 100;

/** Folds `events` onto `state` like `fold`, in slices of `SLICE` events with a turn of the loop after each. */
export const foldInSlices = async (
  events: readonly Event[],
  state: State = emptyState,
): Promise<State> => {
  let current = state;
  for (let from = 0; from < events.length; from += SLICE) {
    current = fold(events.slice(from, from + SLICE), current, from);
    await setImmediate();
  }
  return current;
};
