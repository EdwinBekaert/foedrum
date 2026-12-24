// `foedrum doctor`'s system map: each repository of foedrum.jsonc read in its clone at
// `origin/<base>` with the readers the planners' map is recorded with, so a person sees what they
// read, and at which commit. The rules are docs/design/intake/system-map.md's.

import { join } from 'node:path';
import { breweryMapPath, readTestMap, testMaps } from '../checks/test-map.ts';
import {
  entryOf,
  gitWhy,
  type ManifestFile,
  manifestsAt,
  modulesOf,
} from '../engine/system-map.ts';
import { hasStartScript, npmManifest } from '../formats/npm-manifest.ts';
import { messageOf } from '../platform/errors.ts';
import { BreweryConfig } from '../schemas/brewery-config.ts';
import { readJsonc } from '../schemas/read.ts';
import type { SystemMapEntry } from '../schemas/system-map.ts';
import type { Git } from '../workspace/git.ts';
import { attemptClone } from './serve-config.ts';

/** A repository of the map as doctor read it: its entry at a commit, or why it could not. */
export interface DoctorMapRepository {
  repo: string;
  base: string;
  description?: string;
  /** The Brewery's test map of the repository, when it names no docs part. */
  undocumented?: string;
  /** It names no `systemRun`, and the default one, `npm start`, finds nothing to start. */
  nothingToStart?: true;
  read: { commit: string; entry: SystemMapEntry } | { unread: string };
}

export interface DoctorMapSources {
  git: Git;
  home: string;
  cwd: string;
  /** The text of the file at `path`, or undefined when there is none. */
  readFile: (path: string) => string | undefined;
  /** Whether a clone is there to read. */
  exists: (path: string) => boolean;
}

/**
 * Whether `npm start` at the root of an npm repository finds nothing to run: no `start` script and
 * no `server.js` there. False when its root `package.json` was listed and not read, since it may
 * have one.
 */
const startsNothing = (files: readonly ManifestFile[], listed: readonly string[]): boolean => {
  if (!files.some(({ path }) => npmManifest.matches(path))) return false;
  if (!listed.includes('package.json')) return true;
  const root = files.find(({ path }) => path === 'package.json');
  return (
    root !== undefined &&
    'text' in root &&
    hasStartScript(root.text) === false &&
    !listed.includes('server.js')
  );
};

/** Each repository of the Brewery's foedrum.jsonc, read at its base; none without a readable one. */
export const readDoctorMap = async (sources: DoctorMapSources): Promise<DoctorMapRepository[]> => {
  const { git, home, cwd, readFile, exists } = sources;
  const files = {
    config: readFile(join(cwd, 'foedrum.jsonc')),
    local: readFile(join(cwd, '.foedrum', 'local.jsonc')),
  };
  if (files.config === undefined) return [];
  const read = readJsonc(files.config, BreweryConfig);
  if (!read.valid) return [];
  const repositories = Object.entries(read.value.repositories);
  const keptIn = (repo: string) =>
    read.value.repositories[repo]?.testMap === 'brewery' ? 'brewery' : 'repo';
  const brewery = (repo: string) => readFile(join(cwd, breweryMapPath(repo)));
  const undocumented = (repo: string): string | undefined => {
    const text = keptIn(repo) === 'brewery' ? brewery(repo) : undefined;
    const map = text === undefined ? undefined : readTestMap(text);
    return map?.kind === 'map' && map.map.docs === undefined ? breweryMapPath(repo) : undefined;
  };
  return Promise.all(
    repositories.map(async ([repo, repository]): Promise<DoctorMapRepository> => {
      const base = `origin/${repository.base ?? 'main'}`;
      const path = undocumented(repo);
      const named = {
        repo,
        base,
        ...(repository.description === undefined ? {} : { description: repository.description }),
        ...(path === undefined ? {} : { undocumented: path }),
      };
      const clone = attemptClone(files, home, repo);
      if (clone === undefined || !exists(clone)) {
        return { ...named, read: { unread: 'it has no clone here yet' } };
      }
      try {
        const args = ['rev-parse', '--verify', '--end-of-options', `${base}^{commit}`];
        const resolved = await git(clone, args, { timeoutMs: 10_000 });
        const commit = resolved.stdout.trim();
        // A base git was stopped on is not said to be missing.
        if (resolved.killed !== undefined) {
          return {
            ...named,
            read: { unread: `git could not resolve ${base}: ${gitWhy(resolved)}` },
          };
        }
        if (resolved.code !== 0 || commit === '') {
          return { ...named, read: { unread: `its clone has no ${base}` } };
        }
        const manifests = await manifestsAt(git)(clone, commit);
        if ('again' in manifests) return { ...named, read: { unread: manifests.again } };
        const mapAt = testMaps({ git, clone: () => clone, keptIn, brewery });
        const modules = modulesOf(await mapAt(repo, commit));
        const entry = entryOf(manifests.files, modules, manifests.left);
        const idle =
          repository.systemRun === undefined && startsNothing(manifests.files, manifests.listed);
        return { ...named, ...(idle ? { nothingToStart: true } : {}), read: { commit, entry } };
      } catch (error) {
        return { ...named, read: { unread: messageOf(error) } };
      }
    }),
  );
};
