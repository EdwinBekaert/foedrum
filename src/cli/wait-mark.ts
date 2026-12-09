// The moving mark a command that reads or changes the Brewery shows on standard error while it
// reads and folds the store, on a terminal only. The rules are docs/design/humans/commands.md's.

import type { LiveTerminal, ServeShell } from './serve.ts';

/** What the mark needs: the terminal it is drawn on, none and nothing is drawn, and the shell's timers. */
export interface WaitMarkShell extends Pick<ServeShell, 'clock' | 'wait' | 'signal'> {
  terminal: LiveTerminal | undefined;
}

/** Awaits `call` with a moving mark that says `words` beside it, and clears the mark before it returns. */
export type WaitMark = <T>(words: string, call: () => Promise<T>) => Promise<T>;

/** The mark over `shell`: each call to it draws the mark for the length of one `call`. */
export const waitMark = (_shell: WaitMarkShell): WaitMark => {
  throw new Error('not implemented');
};
