// The decision records a change asks its reader for: which to read, which to know of, and which
// could not be read. Pure: the records, the changed paths and the coloured diff in, one text out;
// scripts/adr-list.ts asks git for them.

import type { AdrFile } from './adr-records.ts';

export interface AdrListInput {
  /** The files of docs/adr/ at the base commit, by their names in that folder. */
  records: AdrFile[];
  /** The paths the change touches, from the repository root, with `/`. */
  changed: string[];
  /** `git diff` from the base, coloured with the shell's fixed line colours. */
  diff: string;
}

export const adrListArgs = (_argv: string[]): { base: string } => {
  throw new Error('not implemented');
};

export const listAdrs = (_input: AdrListInput): string => {
  throw new Error('not implemented');
};
