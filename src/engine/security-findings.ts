// Which findings are of the security lens. One that was there before the change goes to an issue in
// the Brewery and is named nowhere outside it: a target repository may be public, and the finding
// would be readable there before it is fixed (docs/design/recipes/follow-on-issues.md).

import { type KeptFinding, placeOf } from '../schemas/out-doc.ts';
import type { Batch } from './fold.ts';
import { lensRounds, roundFindings, withDispositions } from './lens-rounds.ts';
import type { Recipes } from './recipes.ts';

/** The lenses of the step an attempt ran; `undefined` when the Brewery no longer has its recipe. */
export type StepLenses = (stepId: string, attempt: number) => readonly string[] | undefined;

/** `StepLenses` of `batch`, by the recipe each attempt was scheduled under; none without recipes. */
export const stepLensesOf =
  (batch: Batch, recipes: Recipes | undefined): StepLenses =>
  (stepId, attempt) => {
    if (recipes === undefined) return [];
    const name = batch.steps.get(stepId)?.attempts.get(attempt)?.recipe ?? batch.recipe?.name;
    return recipes.find(name ?? '')?.lenses(stepId);
  };

const securityLens = (lens: string): boolean => lens.endsWith('/security');

/**
 * Whether a finding is a security one, by its own lens or its step's. With neither known it counts
 * as one, since a wrong guess the other way publishes it.
 */
export const securityFinding = (
  { lens }: { lens?: string | undefined },
  lenses: readonly string[] | undefined,
): boolean =>
  (lens !== undefined && securityLens(lens)) ||
  (lenses === undefined ? lens === undefined : lenses.some(securityLens));

/** A disposition by what tells it from another, as the lists of dispositions do. */
export const dispositionKey = (found: {
  file?: string | undefined;
  line?: number | undefined;
  why?: string | undefined;
}): string => JSON.stringify([found.file, found.line, found.why]);

/**
 * The dispositions of `batch` that left a security finding as pre-existing, by their keys. One at a
 * place no finding has counts when its step is a security one, as its words may still say what.
 */
export const securityDispositions = (batch: Batch, lensesOf: StepLenses): Set<string> =>
  new Set(
    [...batch.steps.keys()].flatMap((stepId) =>
      lensRounds(batch, stepId).flatMap(({ attempt, ran, dispositions }) => {
        const paired = withDispositions(roundFindings(ran), dispositions);
        const answering = new Map(
          paired.flatMap(({ finding, disposition }) =>
            disposition === undefined ? [] : [[dispositionKey(disposition), finding] as const],
          ),
        );
        return dispositions
          .filter((found) => found.disposition === 'pre-existing')
          .map(dispositionKey)
          .filter((key) => securityFinding(answering.get(key) ?? {}, lensesOf(stepId, attempt)));
      }),
    ),
  );

/**
 * Whether a finding of the round of `attempt` of `stepId` may not be named outside the Brewery: a
 * security one the Taster says was there before the change, or one left as pre-existing.
 */
export const withheldFinding = (
  batch: Batch,
  lensesOf: StepLenses,
): ((stepId: string, attempt: number, finding: KeptFinding) => boolean) => {
  const left = securityDispositions(batch, lensesOf);
  const places = new Set(
    [...batch.steps.keys()].flatMap((stepId) =>
      lensRounds(batch, stepId).flatMap(({ dispositions }) =>
        dispositions
          .filter((found) => left.has(dispositionKey(found)))
          .map((found) => placeOf(found)),
      ),
    ),
  );
  return (stepId, attempt, finding) =>
    securityFinding(finding, lensesOf(stepId, attempt)) &&
    (!finding.introduced || places.has(placeOf(finding)));
};
