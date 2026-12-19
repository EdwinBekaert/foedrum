// The documentation step's skip, decided before its session: no confirmed docs part, or no changed
// path that a page of it describes. The rules are docs/design/checks/test-map.md's.

import type { ReadTestMapAt } from '../checks/test-map.ts';
import type { Git } from '../workspace/git.ts';
import type { AttemptRef } from './attempt-key.ts';
import type { State } from './fold.ts';

/** A test map's `docs` part, or `"none"` for a repository with no documentation. */
export type Docs =
  | 'none'
  | {
      decisions?: string;
      pages: readonly { paths: readonly string[]; describes: readonly string[] }[];
    };

export type DocsSkipWhen = 'no docs part' | 'no doc describes the change';

export interface DocsSkip {
  when: DocsSkipWhen;
  /** What the status comment says beside `when`: what a person does about it. */
  note?: string;
}

/** Why the documentation step ends with no session, or undefined when it runs. */
export const docsSkip = (
  _changed: readonly string[],
  _docs: Docs | undefined,
): DocsSkipWhen | undefined => {
  throw new Error('not implemented');
};

export interface DocsSkipSources {
  state: () => State;
  /** Whether attempt `ref` is the documentation step's: its brewer has the docsOnly guard. */
  docsStep: (ref: AttemptRef) => boolean;
  /** The repository a batch's attempts work in. */
  repository: (batchId: string) => string;
  /** Where a repository's map is kept: in it, or in the Brewery. */
  keptIn: (repo: string) => 'repo' | 'brewery';
  mapAt: ReadTestMapAt;
  git: Git;
  /** The clone a repository's attempt worktrees are added to, where git reads the commits. */
  clone: (repo: string) => string;
}

/** How the scheduled attempt `ref` is skipped, or undefined when it starts as any other. */
export const createDocsSkip =
  (_sources: DocsSkipSources) =>
  async (_ref: AttemptRef): Promise<DocsSkip | undefined> => {
    throw new Error('not implemented');
  };
