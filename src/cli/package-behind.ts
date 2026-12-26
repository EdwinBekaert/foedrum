// What an installed package says of main: the commit its build wrote into dist/commit.json, how
// far main is past it by GitHub's compare, which serve asks and records in the store, and the line
// status says from that record with no request of its own (docs/design/delivery.md).

import { readFileSync } from 'node:fs';
import type { EventStore, PackageBehind } from '../engine/event-store.ts';
import { counted } from '../engine/receipt.ts';
import { parseJson } from '../formats/json.ts';
import { createGitHubClient } from '../github/client.ts';
import { errorCode, firstLineOf, messageOf } from '../platform/errors.ts';
import type { ExecProcess } from '../platform/processes.ts';
import { GitHubAheadBy } from '../schemas/github.ts';
import { CommitSha } from '../schemas/store.ts';
import { z } from '../schemas/zod.ts';

/** Foedrum's own repository on github.com, whose main an installed package is measured against. */
export const FOEDRUM_REPOSITORY = 'EdwinBekaert/foedrum';
/** Where a package names its commit, from the package's root. */
export const COMMIT_FILE = 'dist/commit.json';

const CommitFile = z.object({ commit: CommitSha });

/** The full commit a package's commit file names; none when its `text` names no full commit. */
export const commitIn = (text: string): string | undefined =>
  CommitFile.safeParse(parseJson(text)).data?.commit;

/**
 * The full commit the package was built from, read from `dist/commit.json` two folders up from this
 * module; none when there is no such file or it names no full commit.
 * `moduleUrl` is the URL of the module whose place is read, this one by default.
 */
export const packageCommit = (moduleUrl: string = import.meta.url): string | undefined => {
  try {
    return commitIn(readFileSync(new URL(`../../${COMMIT_FILE}`, moduleUrl), 'utf8'));
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined;
    throw error;
  }
};

const behindLine = (commits: number): string | undefined =>
  commits > 0
    ? `this installed package is ${counted(commits, 'commit')} behind main: install the newest package and restart serve`
    : undefined;

// The second page of one commit: the first lists every changed file, which can pass the client's
// limit however small the page.
const compareWithMain = (commit: string): string =>
  `/repos/${FOEDRUM_REPOSITORY}/compare/${commit}...main?per_page=1&page=2`;

/** How many commits Foedrum's main has beyond `commit`, asked of github.com whatever the Brewery's host. */
const askBehind = async (
  exec: ExecProcess,
  commit: string,
  signal: AbortSignal | undefined,
): Promise<number> => {
  const client = createGitHubClient({ exec });
  const answer = await client.rest('GET', compareWithMain(commit), undefined, signal);
  if (answer.status !== 200) throw new Error(`GitHub answered ${answer.status}`);
  const compared = GitHubAheadBy.safeParse(answer.body);
  if (!compared.success) throw new Error("GitHub's answer holds no count");
  return compared.data.ahead_by;
};

/**
 * Asks GitHub how far main is past `commit` through gh run by `exec`, records the count and gives
 * serve's line for it; one line when GitHub cannot be asked or the count cannot be recorded, and
 * none when `signal` stopped it. It never rejects.
 */
export const fetchPackageBehind = async ({
  exec,
  commit,
  store,
  signal,
}: {
  exec: ExecProcess;
  commit: string | undefined;
  store: Pick<EventStore, 'withTransaction'>;
  signal?: AbortSignal | undefined;
}): Promise<string | undefined> => {
  if (commit === undefined) return undefined;
  let failed = 'could not ask GitHub how far main is past this package';
  try {
    const behind = await askBehind(exec, commit, signal);
    failed = 'could not record how far main is past this package';
    store.withTransaction((tx) => tx.putPackageBehind({ commit, behind }));
    return behindLine(behind);
  } catch (error) {
    return signal?.aborted ? undefined : `${failed}: ${firstLineOf(messageOf(error))}`;
  }
};

/** The line for the count `recorded` for the package at `commit`, or none. */
export const readPackageBehind = (
  commit: string | undefined,
  recorded: PackageBehind | undefined,
): string | undefined =>
  recorded !== undefined && recorded.commit === commit ? behindLine(recorded.behind) : undefined;
