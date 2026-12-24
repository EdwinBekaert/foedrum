// The Brewery's files as `foedrum serve` follows them while it runs: read once they are quiet,
// checked together as a start checks them, and taken over whole or not at all. The rules are
// docs/design/recipes/configuration.md's.

import { sameRepo } from '../engine/task-tree.ts';
import { messageOf } from '../platform/errors.ts';
import { type Counts, liveCounts } from './concurrency-config.ts';
import { oneLine } from './printable.ts';
import type { ServeShell } from './serve.ts';
import { joinedLines, type ServeInputs, type ServeSetup } from './serve-config.ts';
import { settingsChanges } from './settings-changes.ts';

/** How long after the last reported change the files are read: a save writes them in steps. */
export const QUIET_MS = 1000;
/** How often the files are read with no change reported: the operating system may miss one. */
export const SLOW_CHECK_MS = 60_000;

const countsOf = ({ intake, checkConcurrency }: ServeSetup): Counts => ({
  concurrency: intake.capacity,
  ...(checkConcurrency === undefined ? {} : { checkConcurrency }),
});

/**
 * `next`, with what only a restart changes as serve started with it: the store, the lock, the
 * worktrees and the GitHub client are bound to it.
 */
const keptFromStart = (started: ServeSetup, next: ServeSetup): ServeSetup => {
  const listed = (repo: string) => next.repositories.find((each) => sameRepo(each.repo, repo));
  const served = (repo: string) => started.repositories.find((each) => sameRepo(each.repo, repo));
  const repositories = started.repositories.map((was) => {
    const found = listed(was.repo);
    if (found === undefined) return was;
    const { alias, clone, ...live } = found;
    return {
      ...live,
      repo: was.repo,
      source: was.source,
      base: was.base,
      ...(was.alias === undefined ? {} : { alias: was.alias }),
      ...(was.clone === undefined ? {} : { clone: was.clone }),
    };
  });
  return {
    ...next,
    brewery: started.brewery,
    workRoot: started.workRoot,
    stateWorktree: started.stateWorktree,
    github: started.github,
    keepAwake: started.keepAwake,
    repositories,
    intake: {
      ...next.intake,
      repositories: [
        ...next.intake.repositories.flatMap((entry) => {
          const was = served(entry.repo);
          return was?.alias === undefined ? [] : [{ ...entry, repo: was.repo, alias: was.alias }];
        }),
        ...started.intake.repositories.filter(({ repo }) => listed(repo) === undefined),
      ],
    },
    schedules: next.schedules.filter(
      ({ repository }) => repository === undefined || served(repository) !== undefined,
    ),
  };
};

/**
 * The settings serve works with, from `started` on. `look`, at each tick, reads the files of
 * `source` when they are due and gives the lines to say; without a source nothing changes.
 */
export const liveSettings = (
  started: ServeSetup,
  source: ServeShell['settings'],
  clock: () => Date,
) => {
  let current = started;
  // As the files have it, before what only a restart changes is put back.
  let filed = started;
  let configText = '';
  const counts = liveCounts(countsOf(started), () => configText);
  let stop: (() => void) | undefined;
  let reportedAt: number | undefined;
  let readAt = Number.NEGATIVE_INFINITY;
  // What a read found that no report named.
  let unconfirmed: string | undefined;
  // The files last checked, whether they passed or not.
  let checked = JSON.stringify(started.files);
  let mistake = '';
  let unread = '';

  const kept = (problem: string): string => oneLine(`${problem}; keeping the last good settings`);

  /** The files as they are now, with Foedrum's own defaults as the running code started with them. */
  const readFiles = (read: () => ServeInputs['files']): ServeInputs['files'] => {
    const files = read();
    const { defaults } = started.files.brewery;
    return defaults === undefined ? files : { ...files, brewery: { ...files.brewery, defaults } };
  };

  const check = (files: ServeInputs['files']): string[] => {
    const result = started.again(files);
    if (result.kind === 'refused') {
      const problems = result.problems.join('\n');
      if (problems === mistake) return [];
      mistake = problems;
      return result.problems.map(kept);
    }
    mistake = '';
    const changes = settingsChanges(started, filed, result.setup).map(oneLine);
    filed = result.setup;
    current = keptFromStart(started, result.setup);
    configText = String(files.config);
    return [...counts.refresh(), ...changes];
  };

  return {
    /** The setup every step from now on works with. */
    setup: (): ServeSetup => current,
    /** `concurrency` and `checkConcurrency`, the same object until one of them changes. */
    counts: counts.counts,
    watch: (): void => {
      stop = source?.watch(() => {
        reportedAt = clock().getTime();
      });
    },
    stop: (): void => stop?.(),
    look: (): string[] => {
      if (source === undefined) return [];
      const now = clock().getTime();
      if (reportedAt === undefined) {
        if (unconfirmed === undefined && now - readAt < SLOW_CHECK_MS) return [];
      } else if (now - reportedAt < QUIET_MS) return [];
      const reported = reportedAt !== undefined;
      reportedAt = undefined;
      readAt = now;
      let files: ServeInputs['files'];
      try {
        files = readFiles(source.read);
      } catch (error) {
        const line = kept(`the Brewery's files cannot be read: ${joinedLines(messageOf(error))}`);
        if (line === unread) return [];
        unread = line;
        return [line];
      }
      unread = '';
      const text = JSON.stringify(files);
      if (text === checked) {
        unconfirmed = undefined;
        return [];
      }
      // A change no report named may be half saved: it counts once the next tick reads it again.
      if (!reported && unconfirmed !== text) {
        unconfirmed = text;
        return [];
      }
      unconfirmed = undefined;
      checked = text;
      return check(files);
    },
  };
};
