// What leads a batch's line in `foedrum serve`'s live lines, in columns: the rules are
// docs/design/humans/brew.md's.

import { claimedName, saidAs } from '../engine/claim-orders.ts';
import type { Batch, State } from '../engine/fold.ts';
import { totalParts } from '../engine/receipt.ts';
import type { LeadCell } from './live-line.ts';
import { type BoardNames, pullRequestsSaid } from './status-watch.ts';

/** The units of the batch total's parts, in the order of their columns, without a plural `s`. */
const TOTAL_UNITS = ['attempt', 'wall', 'turn', 'token', 'denied'];

/**
 * The cells that lead `batch`'s line at `at`: its Brewery issue, the issue it brews, its recipe
 * (`-` before one is chosen), its pull requests, then its batch total as `foedrum status` gives it
 * short, each part an amount and its unit in a column of its own; any other cell it has nothing
 * for is blank.
 */
export const liveLead = (
  state: State,
  batch: Batch,
  at: Date,
  names: BoardNames | undefined,
): LeadCell[] => {
  const number = saidAs(state, batch);
  const issue = batch.repo === undefined ? '' : claimedName(batch);
  const total = totalParts(batch, at, true).map((part) => {
    const space = part.lastIndexOf(' ');
    return { amount: part.slice(0, space), unit: part.slice(space + 1) };
  });
  return [
    number,
    issue === number ? '' : issue,
    batch.recipe?.name ?? '-',
    pullRequestsSaid(state, batch, names).join('  '),
    ...TOTAL_UNITS.map((unit) => total.find((part) => part.unit.replace(/s$/, '') === unit) ?? ''),
  ];
};
