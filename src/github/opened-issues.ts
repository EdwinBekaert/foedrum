// The query of the search for an issue Foedrum may have opened already, by a marker in its body: the
// issues of its own login, closed ones too, updated since the batch the marker names was ordered.

import { pageSize } from './reads.ts';

/** How far this machine's clock, which orders a batch, may run ahead of GitHub's: one hour. */
const CLOCK_MARGIN_MS = 60 * 60 * 1000;

/**
 * The query that lists the issues `login` opened, for a batch ordered at `orderedAt`; every one of
 * them for an order that recorded no time. The query is the same for each search of a batch, so its
 * unchanged pages answer 304.
 */
export const openedIssuesQuery = (login: string, orderedAt: string | undefined): string => {
  const query = `state=all&creator=${encodeURIComponent(login)}&per_page=${pageSize}`;
  if (orderedAt === undefined) return query;
  const since = new Date(Date.parse(orderedAt) - CLOCK_MARGIN_MS).toISOString();
  return `${query}&since=${encodeURIComponent(since.replace(/\.\d+Z$/, 'Z'))}`;
};
