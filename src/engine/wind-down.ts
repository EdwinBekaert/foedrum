// What a wind-down of the Brewery says and when it is over (#1239, ADR 0472): serve stops once no
// batch brews; a batch that is Ordered, waits for a person or is on tap does not.

import type { State } from './fold.ts';

/** How many batches brew now: the lane a wind-down lets go on to its next step. */
export const brewingCount = (state: State): number =>
  [...state.batches.values()].filter((batch) => batch.lane.kind === 'brewing').length;

/** The line `foedrum status` and serve's live line start with while the Brewery winds down. */
export const windDownLine = (state: State): string | undefined => {
  if (state.windDown === undefined) return undefined;
  const brewing = brewingCount(state);
  return `winding down: ${brewing} ${brewing === 1 ? 'batch' : 'batches'} still brewing, nothing new starts; serve stops when none brews`;
};
