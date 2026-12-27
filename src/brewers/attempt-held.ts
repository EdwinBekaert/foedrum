// What a step of a held batch reads in place of the record: the batches of its repository alone, and
// of its own batch only what ran under the same limits (docs/design/recipes/brewers.md).

import { attemptRecipeOf, type Batch, type State } from '../engine/fold.ts';
import type { StepBrewer, StepBrewers } from '../engine/recipe-files.ts';
import { askedOf, type Repositories } from '../engine/shelf.ts';
import { sameRepo } from '../engine/task-tree.ts';

/** `listed`, or for a step held to `held` only those of that repository. */
export const heldTo = <R extends { readonly repo: string }>(
  listed: readonly R[],
  held: string | undefined,
): readonly R[] =>
  held === undefined ? listed : listed.filter(({ repo }) => sameRepo(repo, held));

/**
 * `batch` without the attempts of a brewer no limit held, such as those of a recipe chosen earlier,
 * and without the answers, decisions, findings and signs that hold their words.
 */
export const heldBatch = (
  state: State,
  batch: Batch,
  brewers: StepBrewers,
  repositories: Repositories | undefined,
): Batch => {
  const under = (stepId: string, attempt: number): boolean => {
    // Its batch has the step, so it has a recipe.
    const recipe = attemptRecipeOf(state, { batchId: batch.id, stepId, attempt }) as string;
    // The files of the base the attempt was scheduled under, which a later choice may have moved.
    const base = batch.steps.get(stepId)?.attempts.get(attempt)?.base;
    const asked = askedOf(state, batch.id, repositories, base);
    const found = brewers.find(recipe, stepId, asked);
    // A step with no brewer, a check or an action, holds no model's words.
    return found === undefined ? brewers.has(recipe, stepId, asked) : found.held !== undefined;
  };
  const cut = new Set<string>();
  const steps = new Map(
    [...batch.steps].map(([id, step]) => {
      const attempts = new Map([...step.attempts].filter(([attempt]) => under(id, attempt)));
      if (attempts.size < step.attempts.size) cut.add(id);
      const inputs = step.inputs.filter(({ attempt }) => under(id, attempt));
      return [id, { ...step, attempts, inputs }] as const;
    }),
  );
  if (cut.size === 0) return { ...batch, steps };
  const { decisions = [], fixed = [], ignored = [], taught = [] } = batch;
  return {
    ...batch,
    steps,
    // A person's note is their own words; a question and why it blocked are the asking attempt's.
    decisions: decisions.filter(
      (each) => each.how !== 'answer' || under(each.stepId, each.attempt),
    ),
    fixed: fixed.filter(({ stepId, attempt }) => under(stepId, attempt)),
    ignored: ignored.filter(({ stepId }) => !cut.has(stepId)),
    taught: taught.filter(({ kind }) => kind === 'recipe-command'),
  };
};

/** `batch` as the step `found` brews reads it: cut by `heldBatch` when that step is held. */
export const batchReadBy = (
  found: StepBrewer,
  state: State,
  batch: Batch,
  brewers: StepBrewers,
  repositories: Repositories | undefined,
): Batch => (found.held === undefined ? batch : heldBatch(state, batch, brewers, repositories));

/** `state` with the batches of `held` alone, the batch `own` as it is given. */
export const heldState = (
  state: State,
  own: Batch,
  held: string,
  repositories: Repositories | undefined,
): State => ({
  ...state,
  batches: new Map(
    [...state.batches].flatMap(([id, batch]) => {
      if (id === own.id) return [[id, own] as const];
      const { repo } = askedOf(state, id, repositories);
      return repo !== undefined && sameRepo(repo, held) ? [[id, batch] as const] : [];
    }),
  ),
});
