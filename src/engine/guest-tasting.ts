// The guest-tasting recipe's one decision of its own: whether a claimed pull request is a proven
// same-repository Dependabot bump, the only pull request whose Tasters are skipped. The facts are
// GitHub's, never the pull request's title or body: whoever opens a pull request writes those.

import { fileName } from '../formats/manifest-reader.ts';
import type { Batch } from './fold.ts';

/** One commit of the pull request, as GitHub names its author and committer and says it signed it. */
export interface BumpCommit {
  /** The login GitHub gives the commit's author. */
  author: string;
  /** The login GitHub gives the commit's committer. */
  committer: string;
  /** Whether GitHub verified the commit's signature. */
  verified: boolean;
}

/** What GitHub says of a claimed pull request, which the Dependabot skip is decided from. */
export interface BumpFacts {
  /** The login that opened the pull request. */
  author: string;
  /** The `owner/name` of the repository its head branch lives in. */
  headRepo: string;
  /** The `owner/name` of the repository it merges into. */
  baseRepo: string;
  /** Every commit of the pull request. */
  commits: readonly BumpCommit[];
  /** The path of every file it changes, from the repository's root. */
  files: readonly string[];
}

export const DEPENDABOT = 'dependabot[bot]';

// GitHub gives its own web-flow account as committer of the commits it makes for Dependabot.
const WEB_FLOW = 'web-flow';

/** The files of a dependency bump: a manifest and its lock file, in the root or in a folder. */
const MANIFESTS: ReadonlySet<string> = new Set([
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
]);

/**
 * Whether the Tasters of a claimed pull request are skipped: only when every condition holds, so a
 * fact GitHub does not give, or gives in part, never skips them.
 */
export function skipsTasters(facts: BumpFacts): boolean {
  return (
    facts.author === DEPENDABOT &&
    // GitHub names a repository in any case.
    facts.headRepo.toLowerCase() === facts.baseRepo.toLowerCase() &&
    facts.commits.length > 0 &&
    facts.commits.every(
      ({ author, committer, verified }) =>
        author === DEPENDABOT && committer === WEB_FLOW && verified,
    ) &&
    facts.files.length > 0 &&
    facts.files.every((file) => MANIFESTS.has(fileName(file)))
  );
}

/** What GitHub says of the pull request `number` of `repo`; rejects when it cannot. */
export type BumpReads = (repo: string, number: number, signal?: AbortSignal) => Promise<BumpFacts>;

/** Whether the Tasters of the pull request `batch` claimed are skipped; false for no claim. */
export type BumpCheck = (batch: Batch, signal?: AbortSignal) => Promise<boolean>;

/** The check the driver runs before each brewer attempt of a claimed pull request. */
export const createBumpCheck =
  (reads: BumpReads): BumpCheck =>
  async ({ repo, issue, claimedPullRequest }, signal) =>
    claimedPullRequest !== undefined &&
    repo !== undefined &&
    skipsTasters(await reads(repo, issue, signal));
