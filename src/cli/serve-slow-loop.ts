// What serve says and records of a loop that took longer than 60 s: the loop's parts, the rule that
// picks the slow ones, and the lines `foedrum serve`, `foedrum status` and `foedrum doctor` show.

import type { LoopPart, SlowLoop } from '../engine/event-store.ts';

/** The slow loop that a loop of `ms`, ending `at`, made of `parts`, is; none when it took 60 s or less. */
export const slowLoopOf = (loop: {
  at: Date;
  ms: number;
  parts: readonly LoopPart[];
}): SlowLoop | undefined => {
  void loop;
  throw new Error('not implemented');
};

/** What serve prints, after `foedrum serve: `, when a loop was slow. */
export const slowLoopLine = (slow: SlowLoop): string => {
  void slow;
  throw new Error('not implemented');
};

/** What `foedrum status` and `foedrum doctor` say of the last slow loop recorded. */
export const lastSlowLoopLine = (slow: SlowLoop): string => {
  void slow;
  throw new Error('not implemented');
};
