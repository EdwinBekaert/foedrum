// `node scripts/adr-list.ts <full commit id>`: the decision records the change since that commit
// asks its reader for. src/checks/adr-list.ts decides; this shell asks git.

import type { Git } from '../src/workspace/git.ts';

export interface RunDeps {
  git: Git;
  /** The checkout's root. */
  root: string;
  out: (text: string) => void;
  err: (text: string) => void;
}

export const run = async (_argv: string[], _deps: RunDeps): Promise<number> => {
  throw new Error('not implemented');
};
