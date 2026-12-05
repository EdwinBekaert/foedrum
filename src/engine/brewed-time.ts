// The time a batch has brewed (ADR 0456): the live line of `foedrum serve` and `foedrum brew` and the
// board of `foedrum status --watch` lead each batch with it.

import type { Batch } from './fold.ts';

/**
 * The milliseconds `batch` has had an attempt under way: the time its attempts cover, each from its
 * start to its end, or to `at` while it runs, with the time two attempts of a group share counted
 * once. An attempt that never finished ends when its batch last went Stuck or was cancelled, so the
 * time between steps and a Stuck batch's hours are not counted. None while no attempt has started.
 */
export const brewedMs = (batch: Batch, at: number): number | undefined => {
  const spans = [...batch.steps.values()].flatMap((step) =>
    [...step.attempts.values()].flatMap((attempt): [number, number][] => {
      if (attempt.phase === 'scheduled') return [];
      const from = Date.parse(attempt.startedAt);
      if (attempt.phase === 'finished') return [[from, Date.parse(attempt.finishedAt)]];
      const runs = batch.lane.kind === 'brewing' && attempt.abandoned !== true;
      return [[from, runs ? at : Date.parse(batch.stoppedAt ?? attempt.startedAt)]];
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
