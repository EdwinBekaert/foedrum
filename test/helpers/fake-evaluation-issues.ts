// A fake of the Brewery's issues for the evaluation of a mixed change: it records what
// it is asked, in order, and answers with the issue 31 (REST id 9,031) for the one it opens.

import type { BreweryIssue, SubIssues } from '../../src/engine/sub-issues.ts';

export interface FakeIssuesOptions {
  /** The issue a search by marker finds: a run before this one opened it. */
  found?: BreweryIssue;
  /** The issues the original is already listed as blocked by. */
  blocked?: BreweryIssue[];
  refuseAdd?: boolean;
  refuseOpen?: boolean;
}

export const fakeIssues = (options: FakeIssuesOptions = {}) => {
  const events: string[] = [];
  const opened: { title: string; body: string; labels: readonly string[] }[] = [];
  /** The order time each search was given. */
  const searched: (string | undefined)[] = [];
  const blocked = options.blocked ?? [];
  const issues: SubIssues = {
    findIssue: async (marker, _signal, orderedAt) => {
      events.push(`find ${marker}`);
      searched.push(orderedAt);
      return options.found;
    },
    openIssue: async (title, body, labels) => {
      events.push('open');
      if (options.refuseOpen === true) throw new Error('GitHub refused the issue');
      opened.push({ title, body, labels });
      return { number: 31, id: 9_031 };
    },
    subIssues: async () => [],
    addSubIssue: async () => {},
    blockedBy: async () => blocked,
    addBlockedBy: async (issue, blockerId) => {
      events.push(`block ${issue} by ${blockerId}`);
      if (options.refuseAdd === true) throw new Error('422: already blocked');
    },
  };
  return { issues, events, opened, searched };
};
