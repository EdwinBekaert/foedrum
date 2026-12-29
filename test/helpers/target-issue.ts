// An open issue as the intake lists it, for tests of what a walk of the queue reads from it.

import type { TargetIssue } from '../../src/engine/issue-claims.ts';

/** The open issue `number` with `labels`, nothing blocking it and no milestone or assignee. */
export const targetIssue = (number: number, labels: readonly string[]): TargetIssue => ({
  number,
  state: 'open',
  pullRequest: false,
  labels: [...labels],
  milestone: undefined,
  assignees: [],
  author: 'ann',
  created: '2026-12-24T12:00:00.000Z',
  blockedBy: 0,
});
