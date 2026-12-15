// Foedrum's edit of a part of a claimed issue the sanitizer changed (ADR 1729): the issue's title
// and body, or one comment, written back as the sanitizer cleaned it, through the login of `gh`.

import type { OrderEdit } from '../engine/order-secrets.ts';
import type { GitHubClient } from './client.ts';

/**
 * The edit of `part` of a batch's claimed issue on GitHub: a refusal of GitHub (the login may not
 * edit it) is an answer, any other failure rejects.
 */
export const githubOrderEdit =
  (_client: Pick<GitHubClient, 'rest'>): OrderEdit =>
  async () => {
    throw new Error('not implemented');
  };
