// What the Barkeeper, an assistant that runs `foedrum` with FOEDRUM_SURFACE=barkeeper set, may do:
// each command read as reading, of a kind the engineer hands over, or refused.

import type { Surface } from '../schemas/events.ts';
import type { State } from './fold.ts';

export type BarkeeperClass = 'reading' | 'kind' | 'refused';

/** How the table classes the command `command`; undefined when it does not name it. */
export const barkeeperClass = (_command: string): BarkeeperClass | undefined => {
  throw new Error('not implemented');
};

/** Who handed the Barkeeper the right of `kind` and since when; undefined while it has none. */
export const rightOf = (
  _state: State,
  _kind: string,
): { by: string; via: Surface; at: string } | undefined => {
  throw new Error('not implemented');
};
