// How far the checkout Foedrum's code runs from is behind origin's main (ADR 1376): serve fetches
// origin's main into the checkout's remote ref at its start and says it; `foedrum status` reads the
// same ref afterwards, with no fetch of its own. git comes in, so its use is tested with a fake
// (ADR 0021).

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { firstLineOf, messageOf } from '../platform/errors.ts';
import { inClone } from './clone-git.ts';
import { type Git, gitFailure } from './git.ts';

/**
 * The line that says the checkout is `commits` behind origin/main and what to do; none when it is
 * not behind.
 */
export const behindLine = (commits: number): string | undefined =>
  commits > 0
    ? `this checkout is ${commits} ${commits === 1 ? 'commit' : 'commits'} behind origin/main: pull and restart serve to run ${commits === 1 ? 'it' : 'them'}`
    : undefined;

/**
 * The checkout Foedrum's own code runs from: the folder two up from this module, as from `src/cli/`
 * and the emitted `dist/cli/` (ADR 0377), when it holds a `.git`; none for an installed package.
 * `moduleUrl` is the URL of the module whose place is read, this one by default.
 */
export const codeCheckout = (moduleUrl: string = import.meta.url): string | undefined => {
  const root = fileURLToPath(new URL('../../', moduleUrl));
  return existsSync(join(root, '.git')) ? root : undefined;
};

/**
 * The line for how far `checkout` is behind origin/main as its remote ref stands, from the last
 * fetch: it fetches nothing. None when it is not behind, or when the ref cannot be read.
 */
export const readBehind = async (
  git: Git,
  checkout: string | undefined,
  signal?: AbortSignal,
): Promise<string | undefined> => {
  if (checkout === undefined) return undefined;
  try {
    const counted = await inClone(git)(
      checkout,
      ['rev-list', '--count', 'HEAD..origin/main'],
      signal === undefined ? {} : { signal },
    );
    const count = counted.stdout.trim();
    return counted.code === 0 && /^\d+$/.test(count) ? behindLine(Number(count)) : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Fetches origin's main into `checkout`'s remote ref, then the line `readBehind` gives; a fetch that
 * fails, or a git that cannot start, is one line that says so, and none when `signal` stopped it.
 * It never rejects.
 */
export const fetchBehind = async (
  git: Git,
  checkout: string | undefined,
  signal?: AbortSignal,
): Promise<string | undefined> => {
  if (checkout === undefined) return undefined;
  let why: string | undefined;
  try {
    const fetched = await inClone(git)(
      checkout,
      ['fetch', 'origin', 'main'],
      signal === undefined ? {} : { signal },
    );
    if (fetched.code !== 0) why = gitFailure(fetched);
  } catch (error) {
    why = firstLineOf(messageOf(error));
  }
  if (signal?.aborted) return undefined;
  return why === undefined
    ? readBehind(git, checkout, signal)
    : `could not fetch origin's main: ${why}`;
};
