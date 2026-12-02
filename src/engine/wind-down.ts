// What a wind-down of the Brewery says and when it is over (ADR 0472): serve stops once no
// batch brews; a batch that is Ordered, waits for a person or is on tap does not.

import { type Batch, runningAttempt, type State } from './fold.ts';
import { pauseOf } from './pauses.ts';

/**
 * Whether `batch` brews: it is in the lane a wind-down lets go on to its next step, and a person's
 * pause holds none of it that is not already running. A paused batch with no attempt started waits
 * for a person's continue (ADR 0202), as a Stuck one does.
 */
const brews = (state: State, batch: Batch): boolean =>
  batch.lane.kind === 'brewing' &&
  (pauseOf(state, batch) === undefined ||
    [...batch.steps.values()].some((step) => runningAttempt(step)?.phase === 'started'));

/** How many batches brew now. */
export const brewingCount = (state: State): number =>
  [...state.batches.values()].filter((batch) => brews(state, batch)).length;

/** The line `foedrum status` and serve's live line start with while the Brewery winds down. */
export const windDownLine = (state: State): string | undefined => {
  if (state.windDown === undefined) return undefined;
  const brewing = brewingCount(state);
  return `winding down: ${brewing} ${brewing === 1 ? 'batch' : 'batches'} still brewing, nothing new starts; serve stops when none brews`;
};
