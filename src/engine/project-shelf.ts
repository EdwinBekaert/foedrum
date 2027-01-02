// The shelf of a Brewery whose repositories may have recipes, brewers and lenses of their own
// (docs/design/recipes/recipes.md): a batch asks with its repository and the commit its files were
// read at, and gets those files over the Brewery's and Foedrum's. The files are read before the
// engine decides, never during: the shelf answers from what was read.

import type { TurnedOff } from '../schemas/brewery-config.ts';
import type { Origin } from '../schemas/events.ts';
import { mapEntryKey } from './fold.ts';
import {
  type BrokenProject,
  brokenProject,
  loadProject,
  type ProjectFiles,
  versionNeedsOff,
  withoutFiles,
} from './project-files.ts';
import {
  type BreweryFile,
  type BreweryFiles,
  type LoadedRecipes,
  loadRecipes,
  nameOf,
  type StepChecks,
} from './recipe-files.ts';
import { type Asked, type Recipes, recipeVersion } from './recipes.ts';
import { type Shelf, shelfOf } from './shelf.ts';
import type { StepAgents } from './step-agents.ts';

/** The files read of each repository at each commit: every setup of a serve answers from them. */
export interface ProjectReads {
  /** The files of `repo` at `commit`, when they were read. */
  get(repo: string, commit: string): ProjectFiles | undefined;
  /** Why the latest read of them failed, when it did. */
  failed(repo: string, commit: string): string | undefined;
  set(repo: string, commit: string, files: ProjectFiles): void;
  fail(repo: string, commit: string, why: string): void;
  /** Forgets everything read: a serve that starts reads what its batches work with again. */
  clear(): void;
}

export function projectReads(): ProjectReads {
  const files = new Map<string, ProjectFiles>();
  const failures = new Map<string, string>();
  return {
    get: (repo, commit) => files.get(mapEntryKey(repo, commit)),
    failed: (repo, commit) => failures.get(mapEntryKey(repo, commit)),
    set: (repo, commit, found) => {
      failures.delete(mapEntryKey(repo, commit));
      files.set(mapEntryKey(repo, commit), found);
    },
    fail: (repo, commit, why) => void failures.set(mapEntryKey(repo, commit), why),
    clear: () => {
      files.clear();
      failures.clear();
    },
  };
}

type Loaded = Extract<LoadedRecipes, { valid: true }>;

export interface ProjectShelfOptions {
  /** The Brewery's files, with Foedrum's defaults. */
  brewery: BreweryFiles;
  turnedOff?: TurnedOff | undefined;
  /** Whether check steps run with no OS sandbox here. */
  unsandboxed: boolean;
  /** Whether the own files of a repository count for its new orders. */
  counts: (repo: string) => boolean;
  reads: ProjectReads;
  /** The brewer that cleans claimed issues, which a project's file of its name must fit. */
  sanitizer?: string | undefined;
  /** The agents of models.jsonc, which a step of a project's recipe that names one must fit. */
  stepAgents?: StepAgents | undefined;
}

/** What is said when the files of `repo` at `commit` cannot be read, for `why`. */
export const unreadFiles = (repo: string, commit: string, why: string): string =>
  `the files of ${repo} at ${commit} cannot be read: ${why}`;

/** Whether a recipe file of `files` is called `name`. */
const hasRecipe = (files: readonly { path: string }[], name: string): boolean =>
  files.some(({ path }) => nameOf(path) === name);

/** `files` without the recipe file `name`, so a version further from the batch is taken. */
const without = <T extends { recipes: readonly BreweryFile[] }>(files: T, name: string): T => ({
  ...files,
  recipes: files.recipes.filter(({ path }) => nameOf(path) !== name),
});

/**
 * The repository and commit whose own files answer `asked`, when any do: those of a batch that
 * recorded they count for it, and any other's while the repository's switch is on. Another batch
 * may have had the same commit read, so that they were read says nothing of who gets them.
 */
export const ownFilesAsked = (
  { repo, commit, counted }: Asked,
  counts: (repo: string) => boolean,
): { repo: string; commit: string } | undefined =>
  repo === undefined || commit === undefined || (counted !== true && !counts(repo))
    ? undefined
    : { repo, commit };

/**
 * The shelf over `house`, the Brewery's load, and the files of each repository that `reads` holds.
 * What a batch asks with no commit, or a commit nothing was read at, is the Brewery's, as is what it
 * asks when the repository's own files do not count for it (`ownFilesAsked`). A commit that was read
 * gives the repository's files over the Brewery's; a commit whose read failed, or whose files are
 * broken, gives nothing, so no other version is used in its place but for the files the asker names
 * as replaced by an answer.
 */
export function projectShelf(house: Loaded, options: ProjectShelfOptions): Shelf {
  const { brewery, turnedOff, unsandboxed, counts, reads, sanitizer, stepAgents } = options;
  const own = shelfOf(house, turnedOff);
  // One load for each commit and for each way of asking: a new order's, or a running batch's.
  const loads = new Map<string, { load: LoadedRecipes; shelf?: Shelf }>();
  const broken = new Map<string, BrokenProject | undefined>();
  const kept = (key: string, read: () => LoadedRecipes) => {
    let made = loads.get(key);
    if (made === undefined) {
      const load = read();
      made = { load, ...(load.valid ? { shelf: shelfOf(load, turnedOff) } : {}) };
      loads.set(key, made);
    }
    return made;
  };
  /** The files of `repo` at `commit`, but those the engineer's answer replaced for `asked`. */
  const ownFiles = (repo: string, commit: string, { replaced = [] }: Asked) => {
    const files = reads.get(repo, commit);
    return files === undefined || replaced.length === 0
      ? files
      : withoutFiles(files, new Set(replaced));
  };
  /** The key of a load of `repo` at `commit` for `asked`, which its replaced files are part of. */
  const keyFor = (repo: string, commit: string, { replaced = [] }: Asked) =>
    JSON.stringify([mapEntryKey(repo, commit), replaced]);
  const loadOf = (asked: Asked, running: boolean) => {
    const at = ownFilesAsked(asked, counts);
    if (at === undefined) return undefined;
    const { repo, commit } = at;
    const files = ownFiles(repo, commit, asked);
    if (files === undefined) {
      const why = reads.failed(repo, commit);
      return why === undefined
        ? undefined
        : {
            load: {
              valid: false,
              problems: [unreadFiles(repo, commit, why)],
            } satisfies LoadedRecipes,
          };
    }
    return kept(`${keyFor(repo, commit, asked)} ${running}`, () =>
      loadProject(brewery, repo, files, {
        turnedOff,
        unsandboxed,
        running,
        sanitizer,
        stepAgents,
      }),
    );
  };
  /** The files of its repository that count for what `asked` asks, when they were read. */
  const filesAsked = (asked: Asked | undefined) => {
    if (asked === undefined) return undefined;
    const at = ownFilesAsked(asked, counts);
    const files = at === undefined ? undefined : ownFiles(at.repo, at.commit, asked);
    return at === undefined || files === undefined
      ? undefined
      : { ...at, files, key: keyFor(at.repo, at.commit, asked) };
  };
  /** The versions of the recipe file `name` there are for `asked`, the closest first. */
  const versionsOf = (name: string, asked: Asked | undefined): Origin[] => {
    const held: [Origin, readonly BreweryFile[]][] = [
      ['project', filesAsked(asked)?.files.recipes ?? []],
      ['brewery', brewery.recipes],
      ['default', brewery.defaults?.recipes ?? []],
    ];
    return held.flatMap(([origin, files]) => (hasRecipe(files, name) ? [origin] : []));
  };
  /** The load in which the version `origin` of the recipe file `name` is the closest one. */
  const versionLoad = (name: string, origin: Origin, asked: Asked | undefined) => {
    const house = origin === 'default' ? without(brewery, name) : brewery;
    const own = filesAsked(asked);
    if (own === undefined) {
      return kept(`${origin}/${name}`, () => loadRecipes(house, turnedOff));
    }
    const { repo, files, key } = own;
    return kept(`${key} ${origin}/${name}`, () =>
      loadProject(house, repo, origin === 'project' ? files : without(files, name), {
        turnedOff,
        unsandboxed,
        running: true,
        sanitizer,
      }),
    );
  };
  /**
   * The shelf a batch asking with `asked` works with for the recipe `recipe`; none when its files
   * cannot be had, or the version it names is not there.
   */
  const shelfAt = (asked: Asked | undefined, recipe?: string): Shelf | undefined => {
    const found = asked === undefined ? undefined : loadOf(asked, true);
    const closest = found === undefined ? own : found.shelf;
    const { name, origin } = recipeVersion(recipe ?? '');
    // Broken files give nothing, whichever version is named.
    if (origin === undefined || closest === undefined) return closest;
    return versionsOf(name, asked).includes(origin)
      ? versionLoad(name, origin, asked).shelf
      : undefined;
  };
  /** What answers about the recipe `recipe`: its shelf, and the name it has there. */
  const of = (recipe: string, asked: Asked | undefined) => ({
    shelf: shelfAt(asked, recipe),
    name: recipeVersion(recipe).name,
  });
  const recipes: Recipes = {
    find: (recipe, asked) => {
      const { shelf, name } = of(recipe, asked);
      return shelf?.recipes.find(name, asked);
    },
    turnedOff: (recipe, asked) => {
      // A new order is held by what is broken in its repository's files, a running batch is not.
      const found = asked === undefined ? undefined : loadOf(asked, false);
      if (found !== undefined && !found.load.valid) return found.load.problems.join('; ');
      const { name, origin } = recipeVersion(recipe);
      if (origin !== undefined) {
        const there = versionsOf(name, asked);
        // A name with no version at all is no recipe, which its reader says.
        if (!there.includes(origin)) {
          return there.length === 0
            ? undefined
            : `there is no recipe ${recipe} here: there is ${there.map((each) => `${each}/${name}`).join(' and ')}`;
        }
        const version = versionLoad(name, origin, asked).load;
        if (!version.valid) return version.problems.join('; ');
        return (
          version.recipes.turnedOff?.(name) ??
          (versionNeedsOff(version, recipe, turnedOff).join('; ') || undefined)
        );
      }
      return shelfAt(asked, recipe)?.recipes.turnedOff?.(name, asked);
    },
    projectFiles: counts,
    unreadOwn: reads.failed,
    broken: (asked) => {
      const own = filesAsked(asked);
      if (own === undefined) return undefined;
      const { repo, files, key } = own;
      // Kept, since every pass that holds an order asks it again.
      if (!broken.has(key)) {
        const settings = { turnedOff, unsandboxed, sanitizer, stepAgents };
        broken.set(key, brokenProject(brewery, repo, files, settings));
      }
      return broken.get(key);
    },
    origin: (recipe, asked) => {
      if (recipes.find(recipe, asked) === undefined) return undefined;
      const { name, origin } = recipeVersion(recipe);
      return origin ?? versionsOf(name, asked)[0];
    },
    stepFiles: (recipe, id, asked) => {
      const { shelf, name } = of(recipe, asked);
      return shelf?.recipes.stepFiles?.(name, id, asked);
    },
  };
  const brewers: Shelf['brewers'] = {
    find: (recipe, id, asked) => {
      const { shelf, name } = of(recipe, asked);
      return shelf?.brewers.find(name, id, asked);
    },
    has: (recipe, id, asked) => {
      const { shelf, name } = of(recipe, asked);
      return shelf?.brewers.has(name, id, asked) ?? false;
    },
    lens: (name, asked) => shelfAt(asked)?.brewers.lens(name, asked),
    building: (asked = {}) => {
      // A sub-order is a new order, held by what is broken in its repository's files.
      const found = loadOf(asked, false);
      if (found !== undefined && !found.load.valid) {
        return { broken: found.load.problems.join('; ') };
      }
      // Files that count and were not read never give the Brewery's list in their place.
      const at = ownFilesAsked(asked, counts);
      if (found === undefined && at !== undefined) {
        return { broken: unreadFiles(at.repo, at.commit, 'they were not read') };
      }
      return (found?.shelf ?? own).brewers.building?.(asked) ?? { choices: [] };
    },
  };
  const checks: StepChecks = {
    find: (recipe, id, asked) => {
      const { shelf, name } = of(recipe, asked);
      return shelf?.checks.find(name, id, asked);
    },
    any: () => own.checks.any(),
    proves: (recipe, id, asked) => {
      const { shelf, name } = of(recipe, asked);
      return shelf?.checks.proves(name, id, asked);
    },
    redProof: (recipe, asked) => {
      const { shelf, name } = of(recipe, asked);
      return shelf?.checks.redProof(name, asked);
    },
    surveys: (recipe, id, asked) => {
      const { shelf, name } = of(recipe, asked);
      return shelf?.checks.surveys?.(name, id, asked);
    },
    surveyCheck: (recipe, asked) => {
      const { shelf, name } = of(recipe, asked);
      return shelf?.checks.surveyCheck?.(name, asked);
    },
    measures: (recipe, id, asked) => {
      const { shelf, name } = of(recipe, asked);
      return shelf?.checks.measures?.(name, id, asked) ?? false;
    },
    runsSystem: (recipe, id, asked) => {
      const { shelf, name } = of(recipe, asked);
      return shelf?.checks.runsSystem?.(name, id, asked) ?? false;
    },
  };
  return {
    recipes,
    brewers,
    checks,
    brewer: (name, asked) => shelfAt(asked)?.brewer(name, asked),
    offers: (kind, asked) => shelfAt(asked)?.offers(kind, asked) ?? [],
  };
}
