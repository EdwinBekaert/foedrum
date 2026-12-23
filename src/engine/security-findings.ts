// Which findings are of the security lens. One that was there before the change goes to an issue in
// the Brewery and is named nowhere outside it: a target repository may be public, and the finding
// would be readable there before it is fixed (docs/design/recipes/follow-on-issues.md).

import { dispositionsOf, type KeptFinding, placeOf } from '../schemas/out-doc.ts';
import type { Batch } from './fold.ts';
import { lensRounds, reviewed, roundFindings, withDispositions } from './lens-rounds.ts';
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
 * The `pre-existing` dispositions of `batch` that may be about a security finding, as their words
 * may then say what. Any answer at the place of a security finding counts, whichever finding it was
 * paired with: among a group one that names no step is credited to one reviewer only. One at a place
 * no finding of its round has counts when the round's step is a security one. One at a place no
 * finding has at all counts when any step that tasted is, if it names no step, whose line may then
 * be wrong, or no round holds it.
 */
const leftSecurity = (batch: Batch, lensesOf: StepLenses) => {
  const rounds = [...batch.steps.keys()].flatMap((stepId) =>
    lensRounds(batch, stepId).map(({ attempt, ran, dispositions }) => ({
      findings: roundFindings(ran),
      dispositions,
      lenses: lensesOf(stepId, attempt),
    })),
  );
  const held = rounds.flatMap(({ findings, dispositions, lenses }) => {
    const answering = new Map(
      withDispositions(findings, dispositions).flatMap(({ finding, disposition }) =>
        disposition === undefined ? [] : [[dispositionKey(disposition), finding] as const],
      ),
    );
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
      if (found.disposition !== 'pre-existing') return false;
      const there = rounds.flatMap(({ findings, lenses }) =>
        findings
          .filter(({ file, line }) => file === found.file && line === found.line)
          .map((finding) => securityFinding(finding, lenses)),
      );
      return there.length > 0
        ? there.includes(true)
        : (found.step === undefined || !credited.has(dispositionKey(found))) &&
            rounds.some(({ lenses }) => securityFinding({}, lenses));
    });
  return [...held, ...unheld];
};

/** `leftSecurity` of `batch`, by their keys. */
export const securityDispositions = (batch: Batch, lensesOf: StepLenses): Set<string> =>
  new Set(leftSecurity(batch, lensesOf).map(dispositionKey));

/**
 * Whether a `pre-existing` answer of `batch` can be about a finding of `stepId`. One at a file is
 * answered where the step had raised at its place before an answer there that names the step or
 * none. No place tells one about the change as a whole from another, so it is answered only when a
 * round paired an answer with a finding of its words.
 */
const leftAnswered = (batch: Batch): ((stepId: string, finding: KeptFinding) => boolean) => {
  const wordsOf = (stepId: string, { why }: KeptFinding) => JSON.stringify([stepId, why]);
  const paired = new Set(
    [...batch.steps.keys()].flatMap((stepId) =>
      lensRounds(batch, stepId).flatMap(({ ran, dispositions }) =>
        withDispositions(roundFindings(ran), dispositions).flatMap(({ finding, disposition }) =>
          finding.file === undefined && disposition?.disposition === 'pre-existing'
            ? [wordsOf(stepId, finding)]
            : [],
        ),
      ),
    ),
  );
  const raised = new Map<string, Set<string>>();
  const placed = new Set<string>();
  for (const { stepId, attempt } of batch.path ?? []) {
    const ran = batch.steps.get(stepId)?.attempts.get(attempt);
    if (ran?.phase !== 'finished') continue;
    if (reviewed(ran.outcome)) {
      for (const finding of roundFindings(ran)) {
        if (finding.file === undefined) continue;
        const place = placeOf(finding);
        raised.set(place, (raised.get(place) ?? new Set()).add(stepId));
      }
    }
    if (ran.outcome.kind !== 'succeeded') continue;
    for (const answer of dispositionsOf(ran.outcome.output)) {
      if (answer.disposition !== 'pre-existing') continue;
      for (const on of raised.get(placeOf(answer)) ?? []) {
        if ((answer.step ?? on) === on) placed.add(JSON.stringify([on, placeOf(answer)]));
      }
    }
  }
  return (stepId, finding) =>
    finding.file === undefined
      ? paired.has(wordsOf(stepId, finding))
      : placed.has(JSON.stringify([stepId, placeOf(finding)]));
};

/**
 * Whether a finding of the round of `attempt` of `stepId` may not be named outside the Brewery: a
 * security one the Taster says was there before the change, or one left as pre-existing.
 */
export const withheldFinding = (
  batch: Batch,
  lensesOf: StepLenses,
): ((stepId: string, attempt: number, finding: KeptFinding) => boolean) => {
  const answered = leftAnswered(batch);
  return (stepId, attempt, finding) =>
    securityFinding(finding, lensesOf(stepId, attempt)) &&
    (!finding.introduced || answered(stepId, finding));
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
