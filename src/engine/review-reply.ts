// The reply Foedrum posts on a pull request once a review round is done (#1177, ADR 0432): each
// remark of the reviews that sent the batch back, with the disposition its brewer gave it and why.

import type { DriverEffects } from './driver.ts';
import type { MergeBriefHost } from './merge-brief-post.ts';

/** The code host side of a reply: the Brewery's own comments on a pull request. */
export type ReviewReplyHost = Pick<MergeBriefHost, 'find' | 'create'>;

export interface ReviewReplyEffectsOptions {
  host: ReviewReplyHost;
}

/** The reply of each review round that is done, for the driver: due once, found after a kill. */
export const reviewReplyEffects = (_options: ReviewReplyEffectsOptions): DriverEffects => {
  throw new Error('not implemented');
};
