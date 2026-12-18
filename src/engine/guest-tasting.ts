// The guest-tasting recipe's one decision of its own: whether a claimed pull request is a proven
// same-repository Dependabot bump, the only pull request whose Tasters are skipped. The facts are
// GitHub's, never the pull request's title or body: whoever opens a pull request writes those.

/** One commit of the pull request, as GitHub names its committer and says it signed it. */
export interface BumpCommit {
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

const DEPENDABOT = 'dependabot[bot]';

/** The files a dependency bump changes: a manifest and its lock file, in any folder. */
const DEPENDENCY_FILES: ReadonlySet<string> = new Set([
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
]);

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/**
 * Whether the Tasters of a claimed pull request are skipped: only when every condition holds, so a
 * fact GitHub does not give, or gives in part, never skips them. A list that is empty proves
 * nothing, so it never skips.
 */
export function skipsTasters({ author, headRepo, baseRepo, commits, files }: BumpFacts): boolean {
  return (
    author === DEPENDABOT &&
    headRepo.toLowerCase() === baseRepo.toLowerCase() &&
    commits.length > 0 &&
    commits.every(({ committer, verified }) => committer === DEPENDABOT && verified) &&
    files.length > 0 &&
    files.every((path) => DEPENDENCY_FILES.has(nameOf(path)))
  );
}
