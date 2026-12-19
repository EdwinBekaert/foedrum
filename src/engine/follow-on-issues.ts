// A follow-on issue on the target repository once a batch's pull requests merged: one for each
// acceptance item left built in part or missing, and one for each capability a brewer reported
// missing. No follow-on gets a brew label.

import type { IssueMarks } from './claim-effects.ts';
import type { DriverEffects } from './driver.ts';
import type { LaneLabelHost } from './lane-labels.ts';

/** Where the issues open: the issues and labels of a repository. */
export interface FollowOnHost
  extends Pick<IssueMarks, 'findIssue' | 'openIssue'>,
    Pick<LaneLabelHost, 'createLabel'> {}

export interface FollowOnIssueEffectsOptions {
  host: FollowOnHost;
  /** The Brewery repository, `owner/name`. */
  brewery: string;
}

export const followOnIssueEffects = (_options: FollowOnIssueEffectsOptions): DriverEffects => {
  throw new Error('not implemented');
};
