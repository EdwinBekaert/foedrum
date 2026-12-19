// What serve reads to order a Dependabot bump by itself
// (docs/design/intake/open-pull-requests.md): the open pull requests of a repository and one bump's
// facts.

import type { BumpFacts } from './guest-tasting.ts';
import type { PullRequestFacts } from './pull-request-claims.ts';

/** One open pull request as the repository's listing gives it. */
export interface ListedBump {
  number: number;
  /** The login that opened it, or undefined once that account is deleted. */
  author: string | undefined;
  /** The full sha of its head commit. */
  head: string;
}

/** A pull request as `foedrum pr` reads it, with what GitHub says of it for the Dependabot proof. */
export interface ReadBump extends PullRequestFacts {
  facts: BumpFacts;
}

/** What serve reads of a repository's pull requests; each rejects when GitHub does not answer. */
export interface BumpOrderReads {
  /** Every open pull request of `repo`. */
  list(repo: string, signal?: AbortSignal): Promise<readonly ListedBump[]>;
  /** The pull request `number` of `repo` as it stands now, with its facts. */
  read(repo: string, number: number, signal?: AbortSignal): Promise<ReadBump>;
}
