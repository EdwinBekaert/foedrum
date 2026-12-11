// The time a batch has brewed: the live line of `foedrum serve` and `foedrum brew` and the
// board of `foedrum status --watch` lead each batch with it.

import type { Lease } from '../schemas/store.ts';
import { attemptKey } from './attempt-key.ts';
import type { Batch } from './fold.ts';
import { lostLeaseExpiry } from './lost-reason.ts';

/**
 * The milliseconds `batch` has had an attempt under way: the time its attempts cover, each from its
 * start to its end, or to `at` while it runs, with the time two attempts of a group share counted
 * once. An attempt that never finished ends when the Stuck that abandoned it was recorded, or else
 * when its batch was cancelled, so a Stuck batch's hours and its reminders are not counted. None while no attempt has started.
 * An attempt a stopped driver lost ends where its lease ran out, as does a running one whose lease
 * is among `leases` and lapsed: the hours the driver was down are no brewing.
 */
export const brewedMs = (
  batch: Batch,
  at: number,
  leases: readonly Lease[] = [],
): number | undefined => {
  const spans = [...batch.steps.values()].flatMap((step) =>
    [...step.attempts.values()].flatMap((attempt): [number, number][] => {
      if (attempt.phase === 'scheduled') return [];
      const from = Date.parse(attempt.startedAt);
      if (attempt.phase === 'finished') {
        const end = Date.parse(attempt.finishedAt);
        return [[from, Math.min(end, lostLeaseExpiry(attempt.outcome) ?? end)]];
      }
      const runs = batch.lane.kind === 'brewing' && attempt.abandoned !== true;
      const stop = attempt.abandonedAt ?? batch.stoppedAt ?? attempt.startedAt;
      const key = attemptKey.encode({
        batchId: batch.id,
        stepId: step.id,
        attempt: attempt.attempt,
      });
      const lapsed = leases.find((lease) => lease.attemptKey === key)?.expiresAt.getTime();
      return [[from, runs ? Math.min(at, lapsed ?? at) : Date.parse(stop)]];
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
