// Whether a serve drives the Brewery, read from the heartbeat it records in the store (#1376): the
// line `foedrum status` and the watch board start with when none does, never read from the process
// list.

/**
 * The line that says no serve runs, with the time one was last seen to the minute in UTC, or without
 * it when none ever was; none when `seen` is recent enough that a serve runs.
 */
export const notRunningLine = (_seen: Date | undefined, _now: Date): string | undefined => {
  throw new Error('not implemented');
};
