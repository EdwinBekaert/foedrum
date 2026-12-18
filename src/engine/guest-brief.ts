// The brief of a guest tasting: a claimed pull request's batch stops when its recipe ends, as the
// Stuck reason `guest_brief`, and a person answers `post` or `stop`. `post` comments the brief on
// the pull request once, through the effect ledger under `[batch, "guest-brief"]`; `stop` posts
// nothing. Every fact comes from the ledger and every model text goes through the merge brief's
// frame, since the pull request can be public (docs/design/humans/github.md).

import type { DriverEffects } from './driver.ts';
import type { MergeBriefEffectsOptions, MergeBriefHost } from './merge-brief-post.ts';
import type { ChangedFile } from './read-first.ts';

/** The one question a batch whose guest tasting ended asks, which `foedrum answer` answers. */
export const GUEST_BRIEF_QUESTION =
  'The guest tasting is done: post its brief as a comment on the pull request, or stop the batch?';

/** The pull request's comments, title and changed files on the code host, as the Brewery has them. */
export interface GuestBriefHost extends Pick<MergeBriefHost, 'find' | 'create' | 'title'> {
  /** The files the pull request changes, each with the lines it adds and deletes. */
  changedFiles(repo: string, number: number, signal?: AbortSignal): Promise<readonly ChangedFile[]>;
}

export type GuestBriefEffectsOptions = Omit<MergeBriefEffectsOptions, 'host'> & {
  host: GuestBriefHost;
};

/** The effect that comments the brief of each guest batch a person answered `post`, once. */
export const guestBriefEffects = (_options: GuestBriefEffectsOptions): DriverEffects => {
  throw new Error('not implemented');
};
