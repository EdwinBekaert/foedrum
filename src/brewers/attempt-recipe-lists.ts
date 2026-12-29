// The recipes each repository's orders can be built by, for a step that names a recipe for orders
// of several repositories: which repositories they are, and the commit each one's files are read at.

import type { AttemptRef } from '../engine/attempt-key.ts';
import { askedWithAnswer } from '../engine/broken-project.ts';
import type { Batch, State } from '../engine/fold.ts';
import { latestPlan } from '../engine/plan-comment.ts';
import {
  type RecipeList,
  reviewsAPlan,
  type StepBrewer,
  type StepBrewers,
} from '../engine/recipe-files.ts';
import type { Asked } from '../engine/recipes.ts';
import { ownRepoOf } from '../engine/repository-of.ts';
import { askedOf } from '../engine/shelf.ts';
import { sameRepo } from '../engine/task-tree.ts';
import type { AttemptPlansOptions } from './attempt-plans-options.ts';

/** The recipes one repository's orders can be built by. */
export interface RepositoryRecipes {
  repo: string;
  list: RecipeList;
}

/**
 * The commits attempt `n` of `stepId` recorded at its start, or the session it resumes did, and the
 * kept answers about broken files as they were then.
 */
const startRecord = (
  batch: Batch,
  stepId: string,
  n: number,
): { commits: readonly { repo: string; commit: string }[] } & Pick<State, 'replacements'> => {
  const step = batch.steps.get(stepId);
  const ran = step?.attempts.get(n);
  if (step === undefined || ran === undefined || ran.phase === 'scheduled') return { commits: [] };
  const resumes = ran.session?.resumes;
  for (const each of [ran, ...step.attempts.values()]) {
    if (each.phase === 'scheduled') continue;
    if (each !== ran && (resumes === undefined || each.session?.id !== resumes)) continue;
    const commits = each.checkouts ?? each.bases;
    if (commits !== undefined) {
      const { replacements } = each;
      return replacements === undefined ? { commits } : { commits, replacements };
    }
  }
  return { commits: [] };
};

/**
 * What to ask each repository's list with, for the attempt `ref` of `found`; none where the step
 * lists one list. A step that chooses the batch's recipe, or proposals, has its out doc held to one
 * list (`verdicts` marks both), a held step is given its own repository's alone, and a Brewery with
 * one repository has one.
 */
export function repositoriesListed(
  {
    state,
    brewers,
    recipes,
    repositories = [],
  }: Pick<AttemptPlansOptions, 'state' | 'brewers' | 'recipes' | 'repositories'>,
  found: StepBrewer,
  batch: Batch,
  ref: AttemptRef,
): (Asked & { repo: string })[] | undefined {
  if (
    found.choices === undefined ||
    found.verdicts !== undefined ||
    found.held !== undefined ||
    brewers.building === undefined ||
    repositories.length < 2
  ) {
    return undefined;
  }
  // The batch's own repository is read at the commit the batch recorded.
  const own = askedOf(state(), batch.id, repositories);
  // A plan lens judges the plan by what its planner was given, whatever moved since.
  const record = (reviewsAPlan(found) ? latestPlan(batch) : undefined) ?? ref;
  const { commits, ...kept } = startRecord(batch, record.stepId, record.attempt);
  return repositories.map(({ repo }) => {
    if (own.repo !== undefined && sameRepo(own.repo, repo)) return { ...own, repo: own.repo };
    const at = commits.find((each) => sameRepo(each.repo, repo));
    if (at === undefined) return { repo };
    const asked = { repo, commit: at.commit };
    return recipes === undefined ? asked : { ...askedWithAnswer(kept, recipes, asked), repo };
  });
}

/**
 * The repositories other than the batch's own whose lists attempt `ref` of `found` is to be given:
 * their base is read and recorded at its start. A plan lens takes its planner's.
 */
export function otherRepositories(
  options: Parameters<typeof repositoriesListed>[0],
  found: StepBrewer,
  batch: Batch,
  ref: AttemptRef,
): string[] {
  const own = ownRepoOf(options.state(), batch.id);
  if (own === undefined || reviewsAPlan(found)) return [];
  const listed = repositoriesListed(options, found, batch, ref) ?? [];
  return listed.flatMap(({ repo }) => (sameRepo(own, repo) ? [] : [repo]));
}

/** The list of the repository `asked` asks for. */
export const listOf = (
  brewers: StepBrewers,
  asked: Asked & { repo: string },
): RepositoryRecipes => ({
  repo: asked.repo,
  list: brewers.building?.(asked) ?? { choices: [] },
});
