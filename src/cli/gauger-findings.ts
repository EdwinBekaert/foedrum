// Which of a findings stop's open findings are about a test file the batch's Gauger committed, read
// in the repository's clone as the red proof reads them, so `foedrum answer` marks the fixes the
// Gauger takes before the engine, which runs no git, sends them there.

import { redTestFiles } from '../checks/red-tests.ts';
import { firstWorktree, spanOf, stepCommits } from '../checks/step-commits.ts';
import type { ReadTestMapAt } from '../checks/test-map.ts';
import { type Batch, foldedBatch, type State } from '../engine/fold.ts';
import { provenStepOf } from '../engine/guard-refusal.ts';
import type { Asked, Recipes } from '../engine/recipes.ts';
import { askedOf, type Repositories } from '../engine/shelf.ts';
import { comparedPath, foldsCase } from '../platform/paths.ts';
import type { OpenFinding } from '../schemas/events.ts';
import { isAncestorIn } from '../workspace/clone-git.ts';
import type { Git } from '../workspace/git.ts';

export interface GaugerSources {
  git: Git;
  /** The Brewery's recipes, which say what each proves. */
  recipes: Recipes;
  /** The repositories they are asked with. */
  repositories?: Repositories;
  /** The clone of `repo` as serve finds it; undefined when the Brewery's files do not name it. */
  clone: (repo: string) => string | undefined;
  /** The reader of the repository's test map, given its clone. */
  testMap: (clone: string) => ReadTestMapAt;
  platform: NodeJS.Platform;
}

/**
 * The Gauger of `batch`: the step that a recipe it brewed proves and that has succeeded, the
 * batch's recipe now or one a person moved it away from, as its attempts name them, with the clone
 * of its repository; rejects when git cannot place its rounds.
 */
const gaugerOf = async (batch: Batch, asked: Asked, { git, recipes, clone }: GaugerSources) => {
  const attempts = [...batch.steps.values()].flatMap(({ attempts }) => [...attempts.values()]);
  const names = new Set(
    [batch.recipe?.name, ...attempts.map(({ recipe }) => recipe)].filter(
      (name): name is string => name !== undefined,
    ),
  );
  for (const name of names) {
    const recipe = recipes.find(name, asked);
    const proven = recipe === undefined ? undefined : provenStepOf(recipe);
    if (proven === undefined) continue;
    const worktree = firstWorktree(batch, proven);
    const cloneOf = worktree === undefined ? undefined : clone(worktree.repo);
    if (worktree === undefined || cloneOf === undefined) continue;
    const commits = await stepCommits(batch, proven, isAncestorIn(git, cloneOf));
    if (commits !== undefined) return { of: proven, commits, repo: worktree.repo, clone: cloneOf };
  }
  return undefined;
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
  sources: GaugerSources,
): Promise<number[]> {
  const { git, testMap, platform } = sources;
  const batch = foldedBatch(state, batchId);
  const asked = askedOf(state, batchId, sources.repositories);
  const gauger = await gaugerOf(batch, asked, sources).catch(() => undefined);
  if (gauger === undefined) return [];
  const files = await redTestFiles({
    git,
    clone: gauger.clone,
    head: spanOf(gauger.commits).to,
    testMap: testMap(gauger.clone),
    state,
    batch,
    repo: gauger.repo,
    of: gauger.of,
    platform,
  });
  const foldCase = foldsCase(platform);
  const committed = new Set(files.map((file) => comparedPath(file, foldCase)));
  return fix.filter((number) => {
    const file = open[number - 1]?.file;
    return file !== undefined && committed.has(comparedPath(file, foldCase));
  });
}
