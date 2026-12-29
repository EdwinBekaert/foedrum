// The shelf of a Brewery whose repositories may have recipes, brewers and lenses of their own
// (docs/design/recipes/recipes.md): a batch asks with its repository and the commit its files were
// read at, and gets those files over the Brewery's and Foedrum's. The files are read before the
// engine decides, never during: the shelf answers from what was read.

import type { TurnedOff } from '../schemas/brewery-config.ts';
import { mapEntryKey } from './fold.ts';
import { loadProject, type ProjectFiles } from './project-files.ts';
import { type BreweryFiles, type LoadedRecipes, nameOf, type StepChecks } from './recipe-files.ts';
import type { Asked, Recipes } from './recipes.ts';
import { type Shelf, shelfOf } from './shelf.ts';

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
}

/** What is said when the files of `repo` at `commit` cannot be read, for `why`. */
export const unreadFiles = (repo: string, commit: string, why: string): string =>
  `the files of ${repo} at ${commit} cannot be read: ${why}`;

/** Whether a recipe file of `files` is called `name`. */
const hasRecipe = (files: readonly { path: string }[], name: string): boolean =>
  files.some(({ path }) => nameOf(path) === name);

/**
 * The repository and commit whose own files answer `asked`, when any do: those of a batch that
 * recorded they count for it, and, for one that says neither, while the repository's switch is on.
 * Another batch may have had the same commit read, so that they were read says nothing of who gets
 * them.
 */
export const ownFilesAsked = (
  { repo, commit, counted }: Asked,
  counts: (repo: string) => boolean,
): { repo: string; commit: string } | undefined =>
  repo === undefined || commit === undefined || !(counted ?? counts(repo))
    ? undefined
    : { repo, commit };

/**
 * The shelf over `house`, the Brewery's load, and the files of each repository that `reads` holds.
 * What a batch asks with no commit, or a commit nothing was read at, is the Brewery's, as is what it
 * asks when the repository's own files do not count for it (`ownFilesAsked`). A commit that was read
 * gives the repository's files over the Brewery's; a commit whose read failed, or whose files are
 * broken, gives nothing, so no other version is ever used in its place.
 */
export function projectShelf(house: Loaded, options: ProjectShelfOptions): Shelf {
  const { brewery, turnedOff, unsandboxed, counts, reads, sanitizer } = options;
  const own = shelfOf(house, turnedOff);
  // One load for each commit and for each way of asking: a new order's, or a running batch's.
  const loads = new Map<string, { load: LoadedRecipes; shelf?: Shelf }>();
  const loadOf = (asked: Asked, running: boolean) => {
    const at = ownFilesAsked(asked, counts);
    if (at === undefined) return undefined;
    const { repo, commit } = at;
    const files = reads.get(repo, commit);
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
    const key = `${mapEntryKey(repo, commit)} ${running}`;
    const kept = loads.get(key);
    if (kept !== undefined) return kept;
    const load = loadProject(brewery, repo, files, {
      turnedOff,
      unsandboxed,
      running,
      sanitizer,
    });
    const made = { load, ...(load.valid ? { shelf: shelfOf(load, turnedOff) } : {}) };
    loads.set(key, made);
    return made;
  };
  /** The shelf a batch asking with `asked` works with; none when its files cannot be had. */
  const shelfAt = (asked: Asked | undefined): Shelf | undefined => {
    const found = asked === undefined ? undefined : loadOf(asked, true);
    return found === undefined ? own : found.shelf;
  };
  const recipes: Recipes = {
    find: (name, asked) => shelfAt(asked)?.recipes.find(name, asked),
    turnedOff: (name, asked) => {
      // A new order is held by what is broken in its repository's files, a running batch is not.
      const found = asked === undefined ? undefined : loadOf(asked, false);
      if (found !== undefined && !found.load.valid) return found.load.problems.join('; ');
      return shelfAt(asked)?.recipes.turnedOff?.(name, asked);
    },
    projectFiles: counts,
    origin: (name, asked) => {
      if (shelfAt(asked)?.recipes.find(name) === undefined) return undefined;
      const at = asked === undefined ? undefined : ownFilesAsked(asked, counts);
      const files = at === undefined ? undefined : reads.get(at.repo, at.commit);
      if (files !== undefined && hasRecipe(files.recipes, name)) return 'project';
      return hasRecipe(brewery.recipes, name) ? 'brewery' : 'default';
    },
  };
  const brewers: Shelf['brewers'] = {
    find: (recipe, id, asked) => shelfAt(asked)?.brewers.find(recipe, id, asked),
    has: (recipe, id, asked) => shelfAt(asked)?.brewers.has(recipe, id, asked) ?? false,
    lens: (name, asked) => shelfAt(asked)?.brewers.lens(name, asked),
  };
  const checks: StepChecks = {
    find: (recipe, id, asked) => shelfAt(asked)?.checks.find(recipe, id, asked),
    any: () => own.checks.any(),
    proves: (recipe, id, asked) => shelfAt(asked)?.checks.proves(recipe, id, asked),
    redProof: (recipe, asked) => shelfAt(asked)?.checks.redProof(recipe, asked),
    surveys: (recipe, id, asked) => shelfAt(asked)?.checks.surveys?.(recipe, id, asked),
    surveyCheck: (recipe, asked) => shelfAt(asked)?.checks.surveyCheck?.(recipe, asked),
    measures: (recipe, id, asked) => shelfAt(asked)?.checks.measures?.(recipe, id, asked) ?? false,
    runsSystem: (recipe, id, asked) =>
      shelfAt(asked)?.checks.runsSystem?.(recipe, id, asked) ?? false,
  };
  return {
    recipes,
    brewers,
    checks,
    brewer: (name, asked) => shelfAt(asked)?.brewer(name, asked),
    offers: (kind, asked) => shelfAt(asked)?.offers(kind, asked) ?? [],
  };
}
