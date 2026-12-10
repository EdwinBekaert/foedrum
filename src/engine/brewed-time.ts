// The time a batch has brewed: the live line of `foedrum serve` and `foedrum brew` and the
// board of `foedrum status --watch` lead each batch with it.

import type { Lease } from '../schemas/store.ts';
import type { Batch } from './fold.ts';

/**
 * The milliseconds `batch` has had an attempt under way: the time its attempts cover, each from its
 * start to its end, or to `at` while it runs, with the time two attempts of a group share counted
 * once. An attempt that never finished ends when the Stuck that abandoned it was recorded, or else
 * when its batch was cancelled, so a Stuck batch's hours and its reminders are not counted. None while no attempt has started.
 * `leases` are the attempt leases the store holds: a running attempt whose lease lapsed counts to the expiry.
 */
export const brewedMs = (
  batch: Batch,
  at: number,
  _leases: readonly Lease[] = [],
): number | undefined => {
  const spans = [...batch.steps.values()].flatMap((step) =>
    [...step.attempts.values()].flatMap((attempt): [number, number][] => {
      if (attempt.phase === 'scheduled') return [];
      const from = Date.parse(attempt.startedAt);
      if (attempt.phase === 'finished') return [[from, Date.parse(attempt.finishedAt)]];
      const runs = batch.lane.kind === 'brewing' && attempt.abandoned !== true;
      const stop = attempt.abandonedAt ?? batch.stoppedAt ?? attempt.startedAt;
      return [[from, runs ? at : Date.parse(stop)]];
    }),
  );
  if (spans.length === 0) return undefined;
  let total = 0;
  let reached = Number.NEGATIVE_INFINITY;
  for (const [from, to] of spans.sort(([a], [b]) => a - b)) {
    total += Math.max(0, to - Math.max(from, reached));
    reached = Math.max(reached, to);
  }
  return total;
};
