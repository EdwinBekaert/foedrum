// Where an attempt the tests guard refused goes: from a step whose findings route goes to the step
// whose tests it kept, to that step, once in each pass, instead of trying again until the batch is
// Stuck (docs/design/checks/red-proof.md).

import type { ScheduleRoute } from '../schemas/events.ts';
import type { StepOutcome } from '../schemas/step-outcome.ts';
import { type Batch, inFixRound, latestAttempt, roundRouteOf } from './fold.ts';
import { routeRounds } from './recipe-files.ts';
import type { Recipe, Recipes } from './recipes.ts';

/** How the reason of an attempt the testsUnchanged guard refused starts. */
export const TESTS_GUARD_REFUSAL = 'the guard testsUnchanged: ';

/** Whether an attempt ended as the testsUnchanged guard refused it. */
export const refusedByGuard = (outcome: StepOutcome): boolean =>
  outcome.kind === 'failed' && outcome.reason.startsWith(TESTS_GUARD_REFUSAL);

/** The step the recipe's first red proof proves, the Gauger's; undefined when it has none. */
export const provenStepOf = (recipe: Recipe): string | undefined =>
  recipe.steps.find((stepId) => recipe.proven(stepId));

/**
 * The step the findings of `stepId` that name the Gauger's tests go back to: the proven step, when
 * `stepId`'s findings route goes to another step, and no group of Tasters shares that route: a step
 * on its own, or the Taster beside Brett.
 */
export function gaugerOf(recipe: Recipe, stepId: string): string | undefined {
  const goto = recipe.routesTo(stepId, 'findings');
  const proven = provenStepOf(recipe);
  const group = recipe.group(stepId);
  const shared = group !== undefined && recipe.reviews(group) === undefined;
  return goto === undefined || goto === proven || shared ? undefined : proven;
}

/**
 * Where the code round goes once attempt `attempt` of `stepId`, the Gauger, succeeds, and from which
 * step's findings: the Taster whose route sent it, when some of that Taster's findings are neither
 * the Gauger's nor a later docs step's, so they go on along the Taster's own findings route. None
 * for a round a person's answer sent, which hands its own findings on, and for a round the step's
 * own route sent.
 */
export function handOnOf(
  recipe: Recipe,
  batch: Batch,
  stepId: string,
  attempt: number,
): { from: string; back: string } | undefined {
  const step = batch.steps.get(stepId);
  const route = step === undefined ? undefined : roundRouteOf(step, attempt);
  // A sender the recipe no longer has, whose file changed under the batch, has no route.
  if (route?.why !== 'findings' || !recipe.has(route.from)) return undefined;
  if (gaugerOf(recipe, route.from) !== stepId) return undefined;
  if (inFixRound(batch, stepId, attempt)) return undefined;
  const taster = batch.steps.get(route.from);
  const latest = taster === undefined ? undefined : latestAttempt(taster);
  const found = latest?.phase === 'finished' ? latest.findings : undefined;
  const { kept = [], more = 0, ofGauger = [], ofDocs = [] } = found ?? {};
  const back = recipe.routesTo(route.from, 'findings');
  if (back === undefined || ofGauger.length === 0) return undefined;
  // A docs step between the route's step and the Taster is on the batch's way in recipe order, so
  // the findings about docs need no code round (docs/design/recipes/tasting.md).
  const docsAt = recipe.steps.indexOf(recipe.docs ?? '');
  const onTheWay =
    docsAt > recipe.steps.indexOf(back) && docsAt < recipe.steps.indexOf(route.from) ? ofDocs : [];
  const waiting = kept.length + more > new Set([...ofGauger, ...onTheWay]).size;
  return waiting ? { from: route.from, back } : undefined;
}

/**
 * The step the Gauger's success goes back to once attempt `attempt` of `stepId` succeeds: the step
 * whose attempt the tests guard refused and whose hand-over sent this round, when the refused round
 * had a route, so it goes on along that route. None for a round that was not a
 * hand-over, and for a refused first attempt, which goes on in recipe order.
 */
export function handedBackOf(batch: Batch, stepId: string, attempt: number): string | undefined {
  return refusedRoundOf(batch, stepId, attempt)?.step;
}

/**
 * The refused round attempt `attempt` of `stepId` was handed over from: its step and the route that
 * sent it, when the tests guard refused the step's latest attempt, which had a route.
 */
export function refusedRoundOf(
  batch: Batch,
  stepId: string,
  attempt: number,
): { step: string; route: ScheduleRoute } | undefined {
  const step = batch.steps.get(stepId);
  const sent = step === undefined ? undefined : roundRouteOf(step, attempt);
  if (sent?.why !== 'failed') return undefined;
  const refused = batch.steps.get(sent.from);
  const latest = refused === undefined ? undefined : latestAttempt(refused);
  if (refused === undefined || latest?.phase !== 'finished') return undefined;
  const route = roundRouteOf(refused, latest.attempt);
  return refusedByGuard(latest.outcome) && route !== undefined
    ? { step: sent.from, route }
    : undefined;
}

/**
 * `gaugerOf` in the recipe `name` of `recipes`, the one an attempt was scheduled under; none when
 * the attempt names no recipe or the Brewery has none of that name any more.
 */
export function gaugerInRecipe(
  recipes: Recipes,
  name: string | undefined,
  stepId: string,
): string | undefined {
  const recipe = name === undefined ? undefined : recipes.find(name);
  return recipe === undefined ? undefined : gaugerOf(recipe, stepId);
}

/**
 * The step an attempt of `stepId` that failed with `reason` goes to along a failed route: the
 * proven step, when `stepId`'s findings route goes to it, the tests guard refused the attempt and
 * the pass has not handed it over yet. A step without that route has nothing to ask of the Gauger,
 * and a second refusal in the same pass is none, so either tries again as after any failure.
 */
export function handOverOf(
  recipe: Recipe,
  batch: Batch,
  stepId: string,
  reason: string,
): string | undefined {
  const proven = provenStepOf(recipe);
  if (proven === undefined || recipe.routesTo(stepId, 'findings') !== proven) return undefined;
  if (!reason.startsWith(TESTS_GUARD_REFUSAL)) return undefined;
  const route = { why: 'failed', goto: proven, perPass: true } as const;
  return routeRounds(batch, recipe.steps, stepId, route, [stepId]) === 0 ? proven : undefined;
}
