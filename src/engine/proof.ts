// The Lab tech's proof: the screenshots, the video and the recorded commands of a walk-through,
// committed to the Brewery's `foedrum/proof` branch, one folder per batch, and linked from the merge
// brief and the status comment. Never on `main`. Git runs only through the injected `Git`.

import type { LabTechReport } from '../schemas/out-doc.ts';
import type { Git } from '../workspace/git.ts';
import type { AttemptStart, BrewerRunner } from './brewer-runner.ts';

/** The branch the proof is committed to, beside `main` and the state branch. */
export const PROOF_BRANCH = 'foedrum/proof';

/** The most bytes one proof file holds; a bigger one is refused, never cut. */
export const MAX_PROOF_FILE_BYTES = 10 * 1024 * 1024;

/** Where a batch's proof is: the proof branch's address on the code host, the batch and the step. */
export interface ProofWhere {
  proofUrl: string;
  batchId: string;
  stepId: string;
}

/** The folder of `batchId` on the proof branch. */
export const proofFolder = (_batchId: string): string => {
  throw new Error('not implemented');
};

/** The place on the proof branch of `file`, a path the out doc names, of the step `stepId` of `batchId`. */
export const proofPath = (_batchId: string, _stepId: string, _file: string): string => {
  throw new Error('not implemented');
};

/** The address on the code host of `file` of the step `where` names. */
export const proofLink = (_where: ProofWhere, _file: string): string => {
  throw new Error('not implemented');
};

/**
 * The merge brief's section for a Lab tech's report: each claim as seen or not seen with its links,
 * the video, and one line on who can open the files. Every text the model wrote goes through `told`.
 */
export const proofLines = (
  _report: LabTechReport,
  _where: ProofWhere,
  _told: (text: string) => string,
): string[] => {
  throw new Error('not implemented');
};

/** A file of the proof as the out doc names it, with what the brewer wrote. */
export interface ProofFile {
  file: string;
  bytes: Uint8Array;
}

export interface WriteProofOptions {
  git: Git;
  /** The Brewery clone. */
  clone: string;
  /** The proof branch's own worktree. */
  worktree: string;
  batchId: string;
  stepId: string;
  files: readonly ProofFile[];
}

export type ProofWritten =
  /** Committed and pushed: the places of the files on the branch. */
  | { kind: 'pushed'; paths: readonly string[] }
  /** Nothing written: a file is outside its folder, too big, or text that looks like a secret. */
  | { kind: 'refused'; reason: string }
  /** Written, not pushed (no network, a remote hook). */
  | { kind: 'failed'; reason: string };

/** Commits `files` as the proof of the step `stepId` of `batchId` and pushes only the proof branch. */
export const writeProof = async (_options: WriteProofOptions): Promise<ProofWritten> => {
  throw new Error('not implemented');
};

/** The proof branch as rack deletes from it. */
export interface ProofShelf {
  /** Deletes the proof folders of the batches that the folders `archive/<date>/` of `dates` hold. */
  drop(dates: readonly string[]): Promise<void>;
}

export interface AgentBrowserOptions {
  /** Whether an attempt is a Lab tech's. */
  needs: (attempt: AttemptStart) => boolean;
  /** The file a command name runs, or `undefined` when it is not on PATH. */
  resolve: (name: string) => string | undefined;
}

/**
 * `runner`, except that the attempt of a Lab tech on a machine without agent-browser never starts a
 * brewer: it ends at once, failed, with one line naming the install.
 */
export const withAgentBrowser = (
  _runner: BrewerRunner,
  _options: AgentBrowserOptions,
): BrewerRunner => {
  throw new Error('not implemented');
};
