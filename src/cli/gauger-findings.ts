// Which of a findings stop's open findings are about a test file the batch's Gauger committed
// (ADR 0506): read in the repository's clone from the Gauger's commits and the repository's test
// map, as the red proof reads them, so `foedrum answer` marks the fixes the Gauger takes before the
// engine, which runs no git, sends them there.

import { redTestFiles } from '../checks/red-tests.ts';
import { stepCommits } from '../checks/step-commits.ts';
import type { ReadTestMapAt } from '../checks/test-map.ts';
import { type Batch, foldedBatch, type State } from '../engine/fold.ts';
import type { Recipes } from '../engine/recipes.ts';
import { foldsCase } from '../platform/paths.ts';
import type { OpenFinding } from '../schemas/events.ts';
import type { Git } from '../workspace/git.ts';

export interface GaugerSources {
  git: Git;
  /** The Brewery's recipes, which say what each proves. */
  recipes: Recipes;
  /** The clone of `repo` as serve finds it; undefined when the Brewery's files do not name it. */
  clone: (repo: string) => string | undefined;
  testMap: ReadTestMapAt;
  platform: NodeJS.Platform;
}

/**
 * The Gauger of `batch`: the step that a recipe it brewed proves and that has succeeded, the
 * batch's recipe now or one a person moved it away from, as its attempts name them.
 */
const gaugerOf = (batch: Batch, recipes: Recipes) => {
  const attempts = [...batch.steps.values()].flatMap(({ attempts }) => [...attempts.values()]);
  const names = new Set(
    [batch.recipe?.name, ...attempts.map(({ recipe }) => recipe)].filter(
      (name): name is string => name !== undefined,
    ),
  );
  for (const name of names) {
    const recipe = recipes.find(name);
    const proven = recipe?.steps.find((id) => recipe.proven(id));
    const commits = proven === undefined ? undefined : stepCommits(batch, proven);
    if (proven !== undefined && commits !== undefined) return { of: proven, commits };
  }
  return undefined;
};

/** The repository the first attempt of `stepId` ran its worktree in. */
const repoOf = (batch: Batch, stepId: string): string | undefined =>
  [...(batch.steps.get(stepId)?.attempts.values() ?? [])]
    .map((attempt) => (attempt.phase === 'scheduled' ? undefined : attempt.worktree?.repo))
    .find((repo) => repo !== undefined);

/**
 * A path as git names it and a finding may write it: forward slashes, no leading `./`, and in one
 * case where the file system takes two cases for one file.
 */
const compared = (path: string, foldCase: boolean): string => {
  const slashed = path.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '');
  return foldCase ? slashed.toLowerCase() : slashed;
};

/**
 * The numbers among `fix` of the `open` findings of batch `batchId`'s findings stop that are about
 * a test file its Gauger committed; none when the batch has no Gauger that succeeded, or the clone
 * of its repository is not known.
 */
export async function gaugerFixes(
  state: State,
  batchId: string,
  open: readonly OpenFinding[],
  fix: readonly number[],
  { git, recipes, clone, testMap, platform }: GaugerSources,
): Promise<number[]> {
  const batch = foldedBatch(state, batchId);
  const gauger = gaugerOf(batch, recipes);
  const repo = gauger === undefined ? undefined : repoOf(batch, gauger.of);
  const cloneOf = repo === undefined ? undefined : clone(repo);
  if (gauger === undefined || repo === undefined || cloneOf === undefined) return [];
  const files = await redTestFiles({
    git,
    clone: cloneOf,
    head: gauger.commits.to,
    testMap,
    state,
    batch,
    repo,
    of: gauger.of,
    platform,
  });
  const foldCase = foldsCase(platform);
  const committed = new Set(files.map((file) => compared(file, foldCase)));
  return fix.filter((number) => {
    const file = open[number - 1]?.file;
    return file !== undefined && committed.has(compared(file, foldCase));
  });
}
