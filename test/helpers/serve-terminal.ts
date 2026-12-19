// The parts of serve's shell that make a test of runServe run on a terminal: a fake screen's live
// lines, and a wait that counts only the pause between two passes, so a test that types commands
// or stops serve at its nth pass reads the same as it does off a terminal.

import type { ServeShell } from '../../src/cli/serve.ts';
import { aborted, fakeScreen } from './fake-screen.ts';

/** What a terminal adds to serve's shell: its live lines, and a pass every second. */
export const terminalShell = (): Pick<ServeShell, 'liveLines' | 'intervalMs'> => ({
  liveLines: fakeScreen(120).liveLines,
  intervalMs: 1000,
});

/**
 * The shell's wait for a serve that stops on `stop`: `step` runs at each pause between two passes,
 * with its number. The redraws and the mark that run beside serve hold until it stops.
 */
export const pausing = (
  stop: AbortController,
  step: (nth: number) => void | Promise<void>,
): ServeShell['wait'] => {
  let nth = 0;
  return async (_ms, signal) => {
    if (signal !== stop.signal) return aborted(signal);
    nth += 1;
    await step(nth);
  };
};
