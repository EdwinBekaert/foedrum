// What ends `foedrum stuck`: one line with how many fingerprints the store holds stops of, or with
// `--history` the counts block: for each fingerprint, how many stops, in how many batches, how many
// a person resolved and how many of those worked, and under it each batch with its stops there.

import { orderName } from '../engine/claim-orders.ts';
import { foldedBatch, type State } from '../engine/fold.ts';
import { stopHistory } from '../engine/stop-history.ts';

const stopsText = (n: number): string => `${n} ${n === 1 ? 'stop' : 'stops'}`;
const batchesText = (n: number): string => `${n} ${n === 1 ? 'batch' : 'batches'}`;

/**
 * The block's lines, a blank line first; none when the store holds no stop. A batch is named as
 * `status` names it, never by the id the store gives it.
 */
export const stuckCounts = (state: State): string[] => {
  const lines = [...stopHistory(state)].flatMap(([fingerprint, history]) => [
    `${fingerprint}: ${stopsText(history.stops)}, ${batchesText(history.perBatch.size)}, ${history.resolved} resolved by a person, ${history.worked} worked`,
    ...[...history.perBatch].map(
      ([batchId, stops]) =>
        `  ${orderName(state, foldedBatch(state, batchId))}  ${stopsText(stops)}`,
    ),
  ]);
  return lines.length === 0 ? [] : ['', ...lines];
};

/** The one line in the block's place, a blank line first; none when the store holds no stop. */
export const stuckKinds = (state: State): string[] => {
  const kinds = stopHistory(state).size;
  return kinds === 0
    ? []
    : ['', `${kinds} ${kinds === 1 ? 'kind' : 'kinds'} of past stops: foedrum stuck --history`];
};
