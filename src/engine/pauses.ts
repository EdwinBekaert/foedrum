// Pauses (ADR 0202): which batches a person's pause holds, and when what runs of them is stopped.

import { type Batch, type Pause, pauseOf, type State } from './fold.ts';

// `pauseOf` lives in the fold, which needs it for the orders a continue makes wait (ADR 0464). Only
// the tests that were here before it moved still import it from this module.
export { pauseOf };

/** Whether the pause holding `batch` has reached its stopAt at `now`: what runs of it is stopped. */
export const stopsNow = (state: State, batch: Batch, now: Date): boolean => {
  const at = pauseOf(state, batch)?.stopAt?.at;
  return at !== undefined && Date.parse(at) <= now.getTime();
};

const clockOf = (at: Date, zone: string): string =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
  }).format(at);

/**
 * When what runs is stopped, in UTC with the time and day in the zone it was given in:
 * `16:30 UTC (17:30 Europe/Brussels, 18 October)` (ADR 0202).
 */
export const stopAtText = ({ at, zone }: NonNullable<Pause['stopAt']>): string => {
  const instant = new Date(at);
  const utc = `${clockOf(instant, 'UTC')} UTC`;
  // The zone was recorded on the machine that paused: the one folding the log may not know it.
  let local: string;
  try {
    const day = new Intl.DateTimeFormat('en-GB', { timeZone: zone, day: 'numeric', month: 'long' });
    local = `${clockOf(instant, zone)} ${zone}, ${day.format(instant)}`;
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    local = zone;
  }
  return `${utc} (${local})`;
};
