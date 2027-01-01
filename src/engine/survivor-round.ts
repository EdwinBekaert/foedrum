// The round Brett's survivors sent to the Gauger, as the batch comes out of its red proof: whether
// the step after it has anything to do, and which steps after that have (docs/design/checks/red-proof.md).

import { roundSender, survivorsSentBack } from '../checks/step-commits.ts';
import type { StepOutcome } from '../schemas/step-outcome.ts';
import { startMergeOf } from './base-merge.ts';
import { type Batch, latestAttempt, placeOnPath, type State } from './fold.ts';
import { provenStepOf } from './guard-refusal.ts';
import { committed } from './ran-in.ts';
import type { Recipe } from './recipes.ts';
import { succeededIn } from './succeeded-attempt.ts';

/** Whether `stepId` last succeeded in the batch's latest run from a recipe choice or a rewind. */
const ranInRun = (batch: Batch, stepId: string): boolean => {
  const done = succeededIn(batch, stepId);
  return done !== undefined && placeOnPath(batch, stepId, done.attempt) >= (batch.runFrom ?? 0);
};

/** A round of the proven step that answers survivors, its latest. */
interface SurvivorRound {
  proven: string;
  /** Its red proof. */
  red: string;
  /** The Taster beside Brett whose findings wait for the round to end; none when it had none. */
  beside?: string;
}

/**
 * The latest round of the proven step of `recipe`, when it answers survivors in the batch's current
 * run: a rewind past it takes back the code the steps after it wrote.
 */
function survivorRound(recipe: Recipe, batch: Batch): SurvivorRound | undefined {
  const proven = provenStepOf(recipe);
  const red = proven === undefined ? undefined : recipe.proofOf(proven);
  if (proven === undefined || red === undefined) return undefined;
  if (survivorsSentBack(batch, proven, red).length === 0 || !ranInRun(batch, proven)) {
    return undefined;
  }
  const route = roundSender(batch, proven, red);
  const beside = route?.why === 'findings' ? route.beside : undefined;
  return { proven, red, ...(beside === undefined ? {} : { beside }) };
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

/**
 * The Taster whose findings go back as the batch reaches `stepId`, the Cellarman's step, after the
 * round for the survivors found beside them; none for any other step or round.
 */
export function tasterWaiting(recipe: Recipe, batch: Batch, stepId: string): string | undefined {
  const round = survivorRound(recipe, batch);
  return round !== undefined && writesCode(recipe, round.red, stepId) ? round.beside : undefined;
}

/**
 * Whether the batch changed only tests since `stepId` last succeeded: it is in a round for survivors
 * alone, no other brewer committed since, no other route sent the batch back and no check merged a
 * base that moved, which brings in code the step never read. So the docs still say what the code does.
 */
export function onlyTestsSince(
  state: State,
  recipe: Recipe,
  batch: Batch,
  stepId: string,
): boolean {
  const round = survivorRound(recipe, batch);
  const step = batch.steps.get(stepId);
  const latest = step && latestAttempt(step);
  if (round === undefined || round.beside !== undefined || latest === undefined) return false;
  if (latest.phase !== 'finished' || latest.outcome.kind !== 'succeeded') return false;
  if (!ranInRun(batch, stepId)) return false;
  const at = placeOnPath(batch, stepId, latest.attempt);
  return !(batch.path ?? []).slice(at + 1).some((ref) => {
    if (startMergeOf(state, { batchId: batch.id, ...ref })?.merged !== undefined) return true;
    if (ref.stepId === round.proven || recipe.check(ref.stepId)) return false;
    const on = batch.steps.get(ref.stepId);
    const attempt = on?.attempts.get(ref.attempt);
    // A route's attempt may start by merging the base, which its own commits do not show.
    return (
      on !== undefined &&
      attempt !== undefined &&
      (attempt.route !== undefined || committed(on, attempt))
    );
  });
}

/** The Taster that reads the tests of the proven step alone, right after its red proof. */
export const testsTasterOf = (recipe: Recipe): string | undefined =>
  recipe.steps.find((stepId) => recipe.proofBefore(stepId) !== undefined);
