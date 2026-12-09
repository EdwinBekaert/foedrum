// A read and fold of the store that give the event loop back, so a timer (the mark a command draws
// while it reads the store) can turn while a long log is read. The state it ends with is `fold`'s.

import { setImmediate } from 'node:timers/promises';
import type { EventStore, StoredEvent } from './event-store.ts';
import { fold, type State } from './fold.ts';

/** Events read, or folded, between two turns of the event loop: a few milliseconds on a large log. */
export const SLICE = 100;

/** What `foldStore` ends with: the events it read, the state they fold to, and the last id read. */
export interface Folded {
  events: StoredEvent[];
  state: State;
  lastId: number;
}

/**
 * Reads the events of `store` after `from.lastId` a slice at a time and folds them onto
 * `from.state`, with a turn of the event loop after each slice. The maps of the state are copied
 * once for the whole read, not once for each slice.
 */
export const foldStore = async (
  store: EventStore,
  from: { state: State; lastId: number },
): Promise<Folded> => {
  const owned = new WeakSet<ReadonlyMap<unknown, unknown>>();
  const events: StoredEvent[] = [];
  let { state, lastId } = from;
  for (;;) {
    const page = store.eventsAfter(lastId, SLICE);
    // A store that gives more than it was asked for is folded a slice at a time all the same.
    for (let at = 0; at < page.length; at += SLICE) {
      const slice = page.slice(at, at + SLICE).map(({ event }) => event);
      state = fold(slice, state, events.length + at, owned);
      await setImmediate();
    }
    events.push(...page);
    lastId = page.at(-1)?.id ?? lastId;
    if (page.length < SLICE) return { events, state, lastId };
  }
};
