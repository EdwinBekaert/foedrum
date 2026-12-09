// The moving mark a command that reads or changes the Brewery shows on standard error while it
// reads and folds the store, on a terminal only. The rules are docs/design/humans/commands.md's.

import type { EventStore, StoredEvent } from '../engine/event-store.ts';
import type { State } from '../engine/fold.ts';
import { foldInSlices } from '../engine/fold-slices.ts';
import { createLiveLine } from './live-line.ts';
import type { LiveTerminal, ServeShell } from './serve.ts';

/** What the mark needs: the terminal it is drawn on, none and nothing is drawn, and the shell's timers. */
export interface WaitMarkShell extends Pick<ServeShell, 'clock' | 'wait' | 'signal'> {
  terminal: LiveTerminal | undefined;
}

/** Awaits `call` with a moving mark that says `words` beside it, and clears the mark before it returns. */
export type WaitMark = <T>(words: string, call: () => Promise<T>) => Promise<T>;

/** The mark over `shell`: each call to it draws the mark for the length of one `call`. */
export const waitMark =
  (shell: WaitMarkShell): WaitMark =>
  async (words, call) => {
    // The live line with no batch to show: its mark and the words, on the live line's own timers.
    const line = createLiveLine({ ...shell, batches: () => [] });
    line.start();
    try {
      return await line.lively(words, call);
    } finally {
      await line.stop();
    }
  };

/** What the mark says while a command reads the store and folds it. */
export const READING_WORDS = 'reading the Brewery…';

/** Runs `call` under `mark` saying `READING_WORDS`, or alone when there is no mark. */
export const reading = <T>(mark: WaitMark | undefined, call: () => Promise<T>): Promise<T> =>
  mark === undefined ? call() : mark(READING_WORDS, call);

/** Every event of `store` and the state they fold to, read and folded under `mark`. */
export const readFolded = (
  mark: WaitMark | undefined,
  store: EventStore,
): Promise<{ events: StoredEvent[]; state: State }> =>
  reading(mark, async () => {
    const events = store.eventsAfter(0);
    return { events, state: await foldInSlices(events.map(({ event }) => event)) };
  });
