// The Brewery's repositories as the attempt plans read them: the commit a plan's paths are
// checked at in each, and the system map read again where a base moved.

import type { PlanRepository } from '../engine/plan-touches.ts';
import { entryOf, type MapModules, manifestsAt, modulesOf } from '../engine/system-map.ts';
import { sameRepo } from '../engine/task-tree.ts';
import { messageOf } from '../platform/errors.ts';
import type { AttemptPlansOptions } from './attempt-plans-options.ts';
import type { createCloneReads } from './clone-reads.ts';

export function createRepositoryReads(
  options: Pick<
    AttemptPlansOptions,
    | 'state'
    | 'git'
    | 'clone'
    | 'repositories'
    | 'fetchBase'
    | 'recordMap'
    | 'mapUnread'
    | 'testMapAt'
  >,
  { gitIn }: Pick<ReturnType<typeof createCloneReads>, 'gitIn'>,
) {
  const { state } = options;

  /**
   * Each repository of the Brewery with the commit a plan's paths in it are checked at:
   * the attempt's own at the commit its worktree started at, another at its base as its clone has
   * it. A base the clone has no ref of is fetched once, through its worktree manager; one that still
   * cannot be read is carried with why, which blocks only a plan that names its repository.
   */
  const planRepositories = async (
    worktree: { repo: string; commit: string } | undefined,
    checkouts: readonly { repo: string; commit: string }[] = [],
  ): Promise<PlanRepository[]> =>
    Promise.all(
      (options.repositories ?? []).map(async ({ repo, base }): Promise<PlanRepository> => {
        const clone = options.clone(repo);
        // The commit the attempt read it at: its worktree's, or its checkout's.
        const ran = [...(worktree === undefined ? [] : [worktree]), ...checkouts].find((each) =>
          sameRepo(each.repo, repo),
        );
        if (ran !== undefined) return { repo, clone, commit: ran.commit };
        const read = gitIn(repo, `the base ${base} of ${repo} was not read`);
        const resolve = async () =>
          (await read(['rev-parse', '--verify', '--end-of-options', `${base}^{commit}`])).trim();
        try {
          return { repo, clone, commit: await resolve() };
        } catch {
          // No ref of it yet: an attempt in that repository fetches, and none may have run.
        }
        try {
          await options.fetchBase?.(repo);
        } catch (error) {
          return {
            repo,
            clone,
            unread: `its base ${base} could not be fetched: ${messageOf(error)}`,
          };
        }
        try {
          return { repo, clone, commit: await resolve() };
        } catch (error) {
          return { repo, clone, unread: messageOf(error) };
        }
      }),
    );

  /**
   * Reads the system map again of each repository whose base commit is not the one its entry was
   * read at, and records it. A base git cannot list, or was stopped or timed out on, is
   * recorded as nothing: `mapUnread` says why, and the next attempt that reads the map tries again.
   */
  const refreshMap = async (): Promise<void> => {
    const { git, recordMap } = options;
    if (git === undefined || recordMap === undefined) return;
    const read = manifestsAt(git);
    for (const at of await planRepositories(undefined)) {
      if (!('commit' in at) || state().systemMap.get(at.repo.toLowerCase())?.commit === at.commit) {
        continue;
      }
      let manifests: Awaited<ReturnType<typeof read>>;
      try {
        manifests = await read(at.clone, at.commit);
      } catch (error) {
        manifests = { again: messageOf(error) };
      }
      if ('again' in manifests) {
        options.mapUnread?.(at.repo, manifests.again);
        continue;
      }
      // A test map that cannot be read is a line of the entry, beside the manifests read.
      let modules: MapModules;
      try {
        modules = modulesOf(await options.testMapAt?.(at.repo, at.commit));
      } catch (error) {
        modules = { unread: messageOf(error) };
      }
      const entry = entryOf(manifests.files, modules, manifests.left);
      recordMap({ type: 'system.mapped', repo: at.repo, commit: at.commit, entry });
    }
  };

  return { planRepositories, refreshMap };
}
