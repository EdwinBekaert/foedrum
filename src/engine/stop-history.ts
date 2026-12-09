import type { Batch, Resolution, State } from './fold.ts';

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

/**
 * What one command, with the step a rewind went back to, did for the stops of one fingerprint:
 * `tried` of its resolutions are known to have worked or failed, and `worked` of them worked.
 */
export interface Remedy {
  command: Resolution['command'];
  toStepId?: string | undefined;
  worked: number;
  tried: number;
}

/**
 * What resolved the stops that had the fingerprint of `batch`'s latest stop, per command and rewind
 * step, in the order the log holds their first resolutions: only the resolutions known to have
 * worked or failed count, so no open stop does, and only those of batches that brewed the recipe of
 * `batch` when they were resolved, since a rewind goes back to a step its recipe has (ADR 1308c).
 */
export function remediesFor(state: State, batch: Batch): Remedy[] {
  const fingerprint = batch.stops?.at(-1)?.fingerprint;
  const remedies = new Map<string, Remedy>();
  for (const { batchId, order, recipe } of state.resolved ?? []) {
    const stop = state.batches.get(batchId)?.stops?.[order - 1];
    const resolution = stop?.resolution;
    if (
      recipe !== batch.recipe?.name ||
      stop?.fingerprint !== fingerprint ||
      resolution?.worked === undefined
    ) {
      continue;
    }
    const { command, toStepId, worked } = resolution;
    const key = JSON.stringify([command, toStepId]);
    const remedy = remedies.get(key) ?? { command, toStepId, worked: 0, tried: 0 };
    remedy.tried += 1;
    if (worked) remedy.worked += 1;
    remedies.set(key, remedy);
  }
  return [...remedies.values()];
}
