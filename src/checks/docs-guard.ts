// The docsOnly guard around the brewer runner: it fails an attempt whose commits change a path
// outside the base's docs part, or change a decision record the base held. The rules are
// docs/design/checks/test-map.md's.

import type { AttemptRef } from '../engine/attempt-key.ts';
import type { BrewerRunner } from '../engine/brewer-runner.ts';
import type { State } from '../engine/fold.ts';
import type { Git } from '../workspace/git.ts';
import type { ReadTestMapAt } from './test-map.ts';

export interface DocsGuardOptions {
  runner: BrewerRunner;
  /** The folded state: the driver's, which has recorded the attempt's start and worktree. */
  state: () => State;
  /** Whether attempt `ref`'s brewer has the docsOnly guard. */
  docsOnly: (ref: AttemptRef) => boolean;
  mapAt: ReadTestMapAt;
  git: Git;
  /** The clone a repository's attempt worktrees are added to, where git reads the commits. */
  clone: (repo: string) => string;
}

export function docsGuarded(_options: DocsGuardOptions): BrewerRunner {
  throw new Error('not implemented');
}
