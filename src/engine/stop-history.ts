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

/** The history of every fingerprint the batches of `state` stopped with, by fingerprint. */
export function stopHistory(_state: State): ReadonlyMap<string, FingerprintHistory> {
  throw new Error('not implemented');
}
