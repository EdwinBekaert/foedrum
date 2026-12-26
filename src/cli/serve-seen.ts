// Whether a serve drives the Brewery, read from the heartbeat it records in the store: the
// line `foedrum status` and the watch board start with when none does, never read from the process
// list.

import type { State } from '../engine/fold.ts';
import { utcMinute } from '../engine/wall-clock.ts';

/** How long a heartbeat counts as a serve that runs. */
const SEEN_FRESH_MS = 120_000;

/**
 * How often serve renews its heartbeat beside the loop, so a tick that takes longer than
 * `SEEN_FRESH_MS`, as a slow cleanup does, still reads as a serve that runs.
 */
export const HEARTBEAT_MS = 30_000;

/** What `behind` says, or nothing when it cannot tell: the board and the text are of the batches. */
export const behindOrNothing = async (
  behind: (() => Promise<string | undefined>) | undefined,
): Promise<string | undefined> => {
  try {
    return await behind?.();
  } catch {
    return undefined;
  }
};

/** The lines `schedules` gives, or none when it cannot tell: the batches are what status is of. */
export const scheduleLinesOrNothing = async (
  schedules: ((state: State) => Promise<readonly string[]>) | undefined,
  state: State,
): Promise<readonly string[]> => {
  try {
    return (await schedules?.(state)) ?? [];
  } catch {
    return [];
  }
};

/**
 * The line that says no serve runs, with the time one was last seen to the minute in UTC, or without
 * it when none ever was; none when `seen` is recent enough that a serve runs.
 */
export const notRunningLine = (seen: Date | undefined, now: Date): string | undefined => {
  if (seen === undefined) return 'serve is not running';
  if (now.getTime() - seen.getTime() <= SEEN_FRESH_MS) return undefined;
  return `serve is not running (last seen ${utcMinute(seen.toISOString())})`;
};
