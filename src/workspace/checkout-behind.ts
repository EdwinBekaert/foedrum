// How far the Brewery's checkout is behind origin's main (#1376): serve fetches origin's main into
// the checkout's remote ref at its start and says it; `foedrum status` reads the same ref afterwards,
// with no fetch of its own. git comes in, so its use is tested with a fake (ADR 0021).

import type { Git } from './git.ts';

/**
 * The line that says the checkout is `commits` behind origin/main and what to do; none when it is
 * not behind.
 */
export const behindLine = (_commits: number): string | undefined => {
  throw new Error('not implemented');
};

/**
 * The line for how far `checkout` is behind origin/main as its remote ref stands, from the last
 * fetch: it fetches nothing. None when it is not behind, or when the ref cannot be read.
 */
export const readBehind = async (_git: Git, _checkout: string): Promise<string | undefined> => {
  throw new Error('not implemented');
};

/**
 * Fetches origin's main into `checkout`'s remote ref, then the line `readBehind` gives; a fetch that
 * fails, or a git that cannot start, is one line that says so. It never rejects.
 */
export const fetchBehind = async (_git: Git, _checkout: string): Promise<string | undefined> => {
  throw new Error('not implemented');
};
