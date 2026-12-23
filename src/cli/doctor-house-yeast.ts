// The house-yeast rule files `foedrum doctor` names, those an attempt leaves out as invalid: the
// Brewery's, and those of each repository that keeps its own, read with git in its clone at
// `origin/<base>`. The rules are docs/design/house-yeast.md's.

import { join } from 'node:path';
import { rulesAt } from '../brewers/attempt-house-yeast.ts';
import { createCloneReads } from '../brewers/clone-reads.ts';
import { type RuleSource, readLayer } from '../brewers/house-yeast.ts';
import { messageOf } from '../platform/errors.ts';
import { BreweryConfig } from '../schemas/brewery-config.ts';
import { readJsonc } from '../schemas/read.ts';
import type { Git } from '../workspace/git.ts';
import type { DoctorMapSources } from './doctor-map.ts';
import { attemptClone } from './serve-config.ts';

export interface DoctorHouseYeast {
  /** Each refused file by its path, from the Brewery's root or, with `repo`, the repository's. */
  invalid: { repo?: string; path: string; reason: string }[];
  /** For each repository whose rules were not read, a line that says so and why. */
  unread: string[];
}

type Sources = DoctorMapSources & {
  /** The Brewery's rule files (`readHouseYeast`). */
  files: readonly RuleSource[];
};

/** The refused rule files of `repo` at `origin/<base>` in `clone`; throws why they were not read. */
const refusedIn = async (git: Git, clone: string | undefined, repo: string, base: string) => {
  const why = `the house-yeast rules of ${repo} were not read`;
  if (clone === undefined) throw new Error(`${why}: it has no clone here yet`);
  const read = createCloneReads({ git, clone: () => clone }).gitIn(repo, why);
  const commit = await read(['rev-parse', '--verify', '--end-of-options', `${base}^{commit}`]);
  const rules = readLayer(await rulesAt(read, why, commit.trim()));
  return rules.invalid.map((file) => ({ repo, ...file }));
};

export const readDoctorHouseYeast = async (sources: Sources): Promise<DoctorHouseYeast> => {
  const { git, home, cwd, readFile, exists } = sources;
  const files = {
    config: readFile(join(cwd, 'foedrum.jsonc')),
    local: readFile(join(cwd, '.foedrum', 'local.jsonc')),
  };
  const found: DoctorHouseYeast = { invalid: readLayer(sources.files).invalid, unread: [] };
  const config = files.config === undefined ? undefined : readJsonc(files.config, BreweryConfig);
  if (!config?.valid) return found;
  const read = await Promise.all(
    Object.entries(config.value.repositories)
      .filter(([, { houseYeast }]) => houseYeast === 'repo')
      .map(async ([repo, { base = 'main' }]) => {
        const clone = attemptClone(files, home, repo);
        const there = clone !== undefined && exists(clone) ? clone : undefined;
        try {
          return { invalid: await refusedIn(git, there, repo, `origin/${base}`), unread: [] };
        } catch (error) {
          return { invalid: [], unread: [messageOf(error)] };
        }
      }),
  );
  return {
    invalid: [...found.invalid, ...read.flatMap(({ invalid }) => invalid)],
    unread: read.flatMap(({ unread }) => unread),
  };
};
