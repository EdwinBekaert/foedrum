// What leads a batch's line in `foedrum serve`'s live lines, in columns: the rules are
// docs/design/humans/brew.md's.

import type { Batch, State } from '../engine/fold.ts';
import type { LeadCell } from './live-line.ts';
import type { BoardNames } from './status-watch.ts';

export const liveLead = (
  _state: State,
  _batch: Batch,
  _at: Date,
  _names: BoardNames | undefined,
): LeadCell[] => {
  throw new Error('not implemented');
};
