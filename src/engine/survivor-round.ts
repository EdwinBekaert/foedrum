// The round Brett's survivors sent to the Gauger, as the batch comes out of its red proof: whether
// the step after it has anything to do (docs/design/checks/red-proof.md).

import { survivorsSentBack } from '../checks/step-commits.ts';
import type { StepOutcome } from '../schemas/step-outcome.ts';
import { type Batch, latestAttempt } from './fold.ts';
import { provenStepOf } from './guard-refusal.ts';
import type { Recipe } from './recipes.ts';
import { succeededIn } from './succeeded-attempt.ts';

/** The proven step of `recipe` and its red proof, when the round the batch is in answers survivors. */
function survivorRound(recipe: Recipe, batch: Batch): { proven: string; red: string } | undefined {
  const proven = provenStepOf(recipe);
  const red = proven === undefined ? undefined : recipe.proofOf(proven);
  if (proven === undefined || red === undefined) return undefined;
  return survivorsSentBack(batch, proven, red).length > 0 ? { proven, red } : undefined;
}

/** Whether a red proof that ended with `outcome` names the tests that pass on the round's own code. */
const passedOnCode = (outcome: StepOutcome): boolean =>
  outcome.kind === 'succeeded' &&
  typeof outcome.output === 'object' &&
  outcome.output !== null &&
  !Array.isArray(outcome.output) &&
  outcome.output.shownBy !== undefined;

/**
 * Whether `stepId` is the Cellarman's step after the red proof `red`: the one a later check's
 * failure goes back to.
 */
const writesCode = (recipe: Recipe, red: string, stepId: string): boolean => {
  const at = recipe.steps.indexOf(stepId);
  return (
    at > recipe.steps.indexOf(red) &&
    recipe.steps
      .slice(at + 1)
      .some((later) => recipe.check(later) && recipe.routesTo(later, 'failed') === stepId)
  );
};

/**
 * Why the batch passes over `stepId`, the Cellarman's step it reaches after a round of survivors:
 * every test of the round passes on the code, which the red proof showed, or found before it refused
 * the round only for killing no survivor (`wentOn`). None for any other round, which has code to
 * write, and for a step that never succeeded.
 */
export function codeStands(recipe: Recipe, batch: Batch, stepId: string): string | undefined {
  const round = survivorRound(recipe, batch);
  if (round === undefined || !writesCode(recipe, round.red, stepId)) return undefined;
  if (succeededIn(batch, stepId) === undefined) return undefined;
  const proof = batch.steps.get(round.red);
  const latest = proof && latestAttempt(proof);
  if (latest?.phase !== 'finished') return undefined;
  return latest.wentOn === true || passedOnCode(latest.outcome)
    ? 'the tests of the round for the surviving mutants pass on the code'
    : undefined;
}
