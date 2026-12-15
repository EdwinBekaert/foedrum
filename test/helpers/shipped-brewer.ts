// A shipped brewer for a test of the brewer's own file, found by its name and never through a
// recipe's step (ADR 0366): the test is about `defaults/brewers/<name>.md`, so it holds when a
// recipe's steps change.

import type { ShelvedBrewer } from '../../src/engine/recipe-files.ts';

/** The shipped brewer `name`, such as `cellarman`: its frontmatter and its instructions. */
export const shippedBrewer = (_name: string): ShelvedBrewer => {
  throw new Error('not implemented');
};
