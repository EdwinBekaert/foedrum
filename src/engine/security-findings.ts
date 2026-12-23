// Which findings are of the security lens. One that was there before the change goes to an issue in
// the Brewery and is named nowhere outside it: a target repository may be public, and the finding
// would be readable there before it is fixed (docs/design/recipes/follow-on-issues.md).

import { dispositionsOf, type KeptFinding, placeOf } from '../schemas/out-doc.ts';
import type { Batch } from './fold.ts';
import { lensRounds, roundFindings, withDispositions } from './lens-rounds.ts';
import type { Recipes } from './recipes.ts';

/** The lenses of the step an attempt ran; `undefined` when its recipe is not to be had. */
export type StepLenses = (stepId: string, attempt: number) => readonly string[] | undefined;

/** `StepLenses` of `batch`, by the recipe each attempt was scheduled under. */
export const stepLensesOf =
  (batch: Batch, recipes: Recipes | undefined): StepLenses =>
  (stepId, attempt) => {
    const name = batch.steps.get(stepId)?.attempts.get(attempt)?.recipe ?? batch.recipe?.name;
    return recipes?.find(name ?? '')?.lenses(stepId);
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

/** What tells a disposition from another. */
export const dispositionKey = (found: {
  file?: string | undefined;
  line?: number | undefined;
  why?: string | undefined;
}): string => JSON.stringify([found.file, found.line, found.why]);

/**
 * The dispositions of every succeeded attempt of `batch` that left a security finding as
 * pre-existing. One at a place no finding has counts when its step is a security one, as its words
 * may still say what. An answer that pairs with no finding of its round, as one to a review's
 * remark or one that left out another step's name, counts by every finding at its place, and where
 * none is and no round holds it, by any step.
 */
const leftSecurity = (batch: Batch, lensesOf: StepLenses) => {
  const rounds = [...batch.steps.keys()].flatMap((stepId) =>
    lensRounds(batch, stepId).map(({ attempt, ran, dispositions }) => ({
      findings: roundFindings(ran),
      dispositions,
      lenses: lensesOf(stepId, attempt),
    })),
  );
  const paired = new Set<string>();
  const held = rounds.flatMap(({ findings, dispositions, lenses }) => {
    const answering = new Map(
      withDispositions(findings, dispositions).flatMap(({ finding, disposition }) =>
        disposition === undefined ? [] : [[dispositionKey(disposition), finding] as const],
      ),
    );
    for (const key of answering.keys()) paired.add(key);
    return dispositions.filter(
      (found) =>
        found.disposition === 'pre-existing' &&
        securityFinding(answering.get(dispositionKey(found)) ?? {}, lenses),
    );
  });
  const credited = new Set(rounds.flatMap(({ dispositions }) => dispositions.map(dispositionKey)));
  const unheld = [...batch.steps.values()]
    .flatMap(({ attempts }) => [...attempts.values()])
    .flatMap((ran) =>
      ran.phase === 'finished' && ran.outcome.kind === 'succeeded'
        ? dispositionsOf(ran.outcome.output)
        : [],
    )
    .filter((found) => {
      if (found.disposition !== 'pre-existing' || paired.has(dispositionKey(found))) return false;
      const there = rounds.flatMap(({ findings, lenses }) =>
        findings
          .filter(({ file, line }) => file === found.file && line === found.line)
          .map((finding) => securityFinding(finding, lenses)),
      );
      return there.length > 0
        ? there.includes(true)
        : !credited.has(dispositionKey(found)) &&
            rounds.some(({ lenses }) => securityFinding({}, lenses));
    });
  return [...held, ...unheld];
};

/** `leftSecurity` of `batch`, by their keys. */
export const securityDispositions = (batch: Batch, lensesOf: StepLenses): Set<string> =>
  new Set(leftSecurity(batch, lensesOf).map(dispositionKey));

/**
 * Whether a finding of the round of `attempt` of `stepId` may not be named outside the Brewery: a
 * security one the Taster says was there before the change, or one left as pre-existing.
 */
export const withheldFinding = (
  batch: Batch,
  lensesOf: StepLenses,
): ((stepId: string, attempt: number, finding: KeptFinding) => boolean) => {
  const places = new Set(leftSecurity(batch, lensesOf).map(placeOf));
  return (stepId, attempt, finding) =>
    securityFinding(finding, lensesOf(stepId, attempt)) &&
    (!finding.introduced || places.has(placeOf(finding)));
};

/**
 * `withheldFinding` of a finding a person skipped past or ignored, which names no attempt: by any
 * attempt of its step, since a wrong guess the other way publishes it.
 */
export const withheldOfStep = (
  batch: Batch,
  lensesOf: StepLenses,
): ((stepId: string, finding: KeptFinding) => boolean) => {
  const withheld = withheldFinding(batch, lensesOf);
  const ran = [...batch.steps.values()].flatMap(({ id, attempts }) =>
    [...attempts.keys()].map((attempt) => ({ stepId: id, attempt })),
  );
  return (stepId, finding) =>
    ran.some((each) => each.stepId === stepId && withheld(stepId, each.attempt, finding));
};
