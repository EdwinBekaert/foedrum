// What an installed package says of main: the commit its build wrote into dist/commit.json, how
// far main is past it by GitHub's compare, which serve asks and records in the store, and the line
// status says from that record with no request of its own.

import type { EventStore, PackageBehind } from '../engine/event-store.ts';
import type { ExecProcess } from '../platform/processes.ts';

/**
 * The full commit the package was built from, read from `dist/commit.json` two folders up from this
 * module; none when there is no such file or it names no full commit.
 * `moduleUrl` is the URL of the module whose place is read, this one by default.
 */
export const packageCommit = (_moduleUrl: string = import.meta.url): string | undefined => {
  throw new Error('not implemented');
};

/**
 * Asks GitHub how far main is past `commit` through gh run by `exec`, records the count and gives
 * serve's line for it; one line when GitHub cannot be asked, and none when `signal` stopped it. It
 * never rejects.
 */
export const fetchPackageBehind = async (_options: {
  exec: ExecProcess;
  commit: string | undefined;
  store: Pick<EventStore, 'packageBehind' | 'withTransaction'>;
  signal?: AbortSignal | undefined;
}): Promise<string | undefined> => {
  throw new Error('not implemented');
};

/** The line for the count `recorded` for the package at `commit`, or none. */
export const readPackageBehind = (
  _commit: string | undefined,
  _recorded: PackageBehind | undefined,
): string | undefined => {
  throw new Error('not implemented');
};
