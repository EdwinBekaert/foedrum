// The parts of a claimed issue the secret scan reads (docs/design/intake/target-issues.md): its title
// with its body by its opener, and each comment its brewers would read by its author, each with
// when it last changed.

import type { Batch } from '../engine/fold.ts';
import type { OrderCheckOptions } from '../engine/order-changes.ts';
import type { OrderPartText } from '../engine/order-secrets.ts';
import type { GitHubClient } from './client.ts';
import type { GitHubReads } from './reads.ts';

/**
 * Reads the parts of `batch`'s claimed issue: the issue, its activity and its approval, from which
 * `orderPartsOf` makes the parts. An issue deleted since has none.
 */
export const githubOrderParts =
  (
    _reads: GitHubReads,
    _client: Pick<GitHubClient, 'graphql'>,
    _options: Pick<OrderCheckOptions, 'users' | 'login' | 'filterOf'>,
  ) =>
  async (_batch: Batch, _signal?: AbortSignal): Promise<OrderPartText[]> => {
    throw new Error('not implemented');
  };
