// How a reason names the check of a reading, for the engine's decisions and the texts alike.

import type { GravityReading } from '../schemas/events.ts';

/**
 * The check a reading is of, as a reason names it: the setup, a named check with its command, or a
 * literal command. Two readings of the same check name it the same.
 */
export const checkOf = (reading: GravityReading): string => {
  if (reading.result === 'skipped') return `the check "${reading.check}"`;
  if (reading.setup === true) return `the setup "${reading.command}"`;
  return reading.check === undefined
    ? `the check "${reading.command}"`
    : `the check "${reading.check}" (${reading.command})`;
};
