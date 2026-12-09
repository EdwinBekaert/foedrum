import type { State } from './fold.ts';

/**
 * What the store holds of one fingerprint's stops: how many, how many in each batch, how many a
 * person resolved, and of those how many worked and how many failed (the rest are not yet known).
 */
export interface FingerprintHistory {
  stops: number;
  perBatch: ReadonlyMap<string, number>;
  resolved: number;
  worked: number;
  failed: number;
}

type Counting = FingerprintHistory & { perBatch: Map<string, number> };

/** The history of every fingerprint the batches of `state` stopped with, by fingerprint. */
export function stopHistory(state: State): ReadonlyMap<string, FingerprintHistory> {
  const history = new Map<string, Counting>();
  for (const [batchId, { stops = [] }] of state.batches) {
    for (const { fingerprint, resolution } of stops) {
      const entry = history.get(fingerprint) ?? {
        stops: 0,
        perBatch: new Map<string, number>(),
        resolved: 0,
        worked: 0,
        failed: 0,
      };
      entry.stops += 1;
      entry.perBatch.set(batchId, (entry.perBatch.get(batchId) ?? 0) + 1);
      if (resolution !== undefined) {
        entry.resolved += 1;
        if (resolution.worked === true) entry.worked += 1;
        if (resolution.worked === false) entry.failed += 1;
      }
      history.set(fingerprint, entry);
    }
  }
  return history;
}
