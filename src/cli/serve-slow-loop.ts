// What serve says and records of a loop that took longer than 60 s: the loop's parts, the rule that
// picks the slow ones, and the lines `foedrum serve`, `foedrum status` and `foedrum doctor` show.

import type { LoopPart, SlowLoop } from '../engine/event-store.ts';
import { utcMinute } from '../engine/wall-clock.ts';

/** A loop is slow past this; serve's heartbeat reads as no serve at twice this. */
const SLOW_LOOP_MS = 60_000;
const NAMED_PARTS = 3;

/** The slow loop that a loop of `ms`, ending `at`, made of `parts`, is; none when it took 60 s or less. */
export const slowLoopOf = (loop: {
  at: Date;
  ms: number;
  parts: readonly LoopPart[];
}): SlowLoop | undefined => {
  if (loop.ms <= SLOW_LOOP_MS) return undefined;
  const slowest = [...loop.parts].sort((a, b) => b.ms - a.ms).slice(0, NAMED_PARTS);
  return { at: loop.at, ms: loop.ms, slowest };
};

const seconds = (ms: number): string => `${Math.round(ms / 1000)} s`;

const partWords = ({ part, batchId, ms }: LoopPart): string =>
  `${batchId === undefined ? part : `${part} ${batchId}`} ${seconds(ms)}`;

const slowestWords = ({ slowest }: SlowLoop): string => slowest.map(partWords).join(', ');

/** What serve prints when a loop was slow, the text of the line without serve's prefix. */
export const slowLoopLine = (slow: SlowLoop): string =>
  `a loop took ${seconds(slow.ms)}; slowest: ${slowestWords(slow)}`;

/** What `foedrum status` and `foedrum doctor` say of the last slow loop recorded. */
export const lastSlowLoopLine = (slow: SlowLoop): string =>
  `the last slow loop of serve ended ${utcMinute(slow.at.toISOString())} and took ${seconds(slow.ms)}; slowest: ${slowestWords(slow)}`;
