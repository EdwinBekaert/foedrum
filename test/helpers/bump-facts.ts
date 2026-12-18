// The facts the Dependabot skip of the guest-tasting recipe is decided from, as the tests of the
// skip and of its reads share them: a bump that meets every condition, and one commit of it.

import type { BumpFacts } from '../../src/engine/guest-tasting.ts';

/** The login GitHub gives Dependabot. */
export const DEPENDABOT = 'dependabot[bot]';

/** The login GitHub gives the committer of a commit Dependabot makes through its web interface. */
export const WEB_FLOW = 'web-flow';

/** One commit of a pull request as the skip reads it. */
export interface CommitFacts {
  /** The login GitHub gives the commit's author. */
  author: string;
  /** The login GitHub gives the commit's committer. */
  committer: string;
  /** Whether GitHub verified the commit's signature. */
  verified: boolean;
}

/** A commit Dependabot authored, GitHub's web-flow committed and GitHub verified; `more` changes it. */
export const bumpCommit = (more: Partial<CommitFacts> = {}): CommitFacts => ({
  author: DEPENDABOT,
  committer: WEB_FLOW,
  verified: true,
  ...more,
});

/** A bump that meets every condition: two such commits, two manifests, a head in its own repository. */
export const bumpFacts = (more: Partial<BumpFacts> = {}): BumpFacts => ({
  author: DEPENDABOT,
  headRepo: 'acme/web',
  baseRepo: 'acme/web',
  commits: [bumpCommit(), bumpCommit()],
  files: ['package.json', 'package-lock.json'],
  ...more,
});
