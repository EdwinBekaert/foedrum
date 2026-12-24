// What a driver on the real machine needs of the Lab tech's proof branch: its address for
// the comments, the shelf rack deletes from, and the runner that stops a Lab tech's step without
// agent-browser, writes the files of one that ran and clears its folder however it ended. The
// branch's worktree is `<workRoot>/proof`.

import { join } from 'node:path';
import type { AttemptRef } from '../engine/attempt-key.ts';
import { startedWorktreePath } from '../engine/base-merge.ts';
import type { AttemptStart, BrewerRunner } from '../engine/brewer-runner.ts';
import type { State } from '../engine/fold.ts';
import {
  clearLabFolder,
  PROOF_BRANCH,
  type ProofShelf,
  proofShelf,
  withAgentBrowser,
  withLabFolderCleared,
  withProof,
  writeProof,
} from '../engine/proof.ts';
import { archivedOn } from '../engine/state-branch-git.ts';
import type { Git } from '../workspace/git.ts';

export interface ProofWiringOptions {
  workRoot: string;
  /** The Brewery's checkout, where the proof worktree is added from. */
  clone: string;
  /** The clone the worktree of an attempt was added to. */
  cloneOf: (ref: AttemptRef) => string;
  /** The state branch's worktree, whose archive folders name the batches whose proof goes. */
  stateWorktree: string;
  git: Git;
  state: () => State;
  /** Whether an attempt's brewer is a Lab tech's. */
  labTech: (ref: AttemptRef) => boolean;
  /** The file a command name runs, or `undefined` when it is not on PATH. */
  resolve: (name: string) => string | undefined;
}

/** The proof branch on the code host, which the status comment and the merge brief link. */
export const proofBranchUrl = (hostname: string, brewery: string): string =>
  `https://${hostname}/${brewery}/blob/${PROOF_BRANCH}`;

export interface ProofWiring {
  /** Rack's deletes from the proof branch. */
  shelf: ProofShelf;
  /** `runner`, with a Lab tech's step stopped without agent-browser, its files written and cleared. */
  runner: (runner: BrewerRunner) => BrewerRunner;
}

export const proofWiring = (options: ProofWiringOptions): ProofWiring => {
  const { workRoot, clone, cloneOf, stateWorktree, git, state, labTech, resolve } = options;
  const branch = { git, clone, worktree: join(workRoot, 'proof') };
  // The attempt's own worktree, where its brewer wrote the files its out doc names.
  const folder = (ref: AttemptRef): string => {
    const path = startedWorktreePath(
      state().batches.get(ref.batchId)?.steps.get(ref.stepId)?.attempts.get(ref.attempt),
    );
    if (path === undefined)
      throw new Error(`the attempt ${ref.stepId}#${ref.attempt} has no worktree`);
    return path;
  };
  return {
    shelf: proofShelf({
      ...branch,
      batchesOf: (dates) => archivedOn(stateWorktree, dates),
    }),
    runner: (runner) => {
      const needs = ({ ref }: AttemptStart): boolean => labTech(ref);
      return withAgentBrowser(
        withLabFolderCleared(
          withProof(runner, {
            folder,
            write: (ref, files) =>
              writeProof({ ...branch, batchId: ref.batchId, stepId: ref.stepId, files }),
          }),
          { needs, clear: async (ref) => clearLabFolder(git, cloneOf(ref), folder(ref)) },
        ),
        { needs, resolve },
      );
    },
  };
};
