// Which findings are of the security lens. One that was there before the change goes to an issue in
// the Brewery and is named nowhere outside it: a target repository may be public, and the finding
// would be readable there before it is fixed (docs/design/recipes/follow-on-issues.md).

import { dispositionsOf, type KeptFinding, placeOf } from '../schemas/out-doc.ts';
import type { Batch } from './fold.ts';
import { lensRounds, roundFindings, spotOf, withDispositions } from './lens-rounds.ts';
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

/**
 * Whether an item of a Taster's risk left is of the security lens. A step of several lenses starts
 * each item with its lens; one that starts with none of them counts as one when any lens is.
 */
export const securityRisk = (risk: string, lenses: readonly string[] | undefined): boolean => {
  if (!securityFinding({}, lenses)) return false;
  const lead = /^`?([^`:]*)`?:/.exec(risk)?.[1];
  const named = lenses?.find((lens) => lens === lead);
  return named === undefined || securityLens(named);
};

/** What tells a disposition from another. */
export const dispositionKey = (found: {
  file?: string | undefined;
  line?: number | undefined;
  why?: string | undefined;
}): string => JSON.stringify([found.file, found.line, found.why]);

/**
 * The keys of the `pre-existing` dispositions of `batch` that may be about a security finding, as
 * their words may then say what. Any answer at the place of a security finding counts, whichever
 * finding it was paired with: among a group one that names no step is credited to one reviewer only.
 * One at a place no finding of its round has counts when the round's step is a security one. One at
 * a place no finding has at all counts when any step that tasted is, if it names no step, whose line
 * may then be wrong, or no round holds it.
 */
export const securityDispositions = (batch: Batch, lensesOf: StepLenses): Set<string> => {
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
  return new Set([...held, ...unheld].map(dispositionKey));
};

/**
 * Whether a `pre-existing` answer of `batch` can be about a finding the round of `attempt` of
 * `stepId` raised. One at a file is answered by any answer at its place, written after that round,
 * that names the step or none. An answer written before the round counts only when it left a finding
 * of an earlier round with the same lens and place: its round paired the two, or paired nothing with
 * the finding, which an answer that names no step may then be about. No place tells one about the
 * change as a whole from another, so it is answered only when a round paired an answer with a
 * finding of its words.
 */
const leftAnswered = (
  batch: Batch,
): ((stepId: string, attempt: number, finding: KeptFinding) => boolean) => {
  const path = batch.path ?? [];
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
  const answers = path.flatMap(({ stepId, attempt }, at) => {
    const ran = batch.steps.get(stepId)?.attempts.get(attempt);
    return ran?.phase === 'finished' && ran.outcome.kind === 'succeeded'
      ? dispositionsOf(ran.outcome.output)
          .filter(({ disposition }) => disposition === 'pre-existing')
          .map((answer) => ({ at, step: answer.step, place: placeOf(answer) }))
      : [];
  });
  return (stepId, attempt, finding) => {
    if (finding.file === undefined) return paired.has(wordsOf(stepId, finding));
    const place = placeOf(finding);
    const answeredAfter = (round: number): boolean => {
      const start = path.findIndex((ref) => ref.stepId === stepId && ref.attempt === round);
      return answers.some(
        (answer) =>
          answer.at > start && answer.place === place && (answer.step ?? stepId) === stepId,
      );
    };
    return (
      answeredAfter(attempt) ||
      lensRounds(batch, stepId, attempt).some((round) =>
        withDispositions(roundFindings(round.ran), round.dispositions).some(
          ({ finding: earlier, disposition }) =>
            spotOf(earlier) === spotOf(finding) &&
            (disposition === undefined
              ? answeredAfter(round.attempt)
              : disposition.disposition === 'pre-existing'),
        ),
      )
    );
  };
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
    (!finding.introduced || answered(stepId, attempt, finding));
};

/**
 * `withheldFinding` of a finding a person skipped past or ignored, which names no attempt. It is a
 * security one by any attempt of its step, since a wrong guess the other way publishes it, and an
 * answer is matched with it from the latest round that raised it in its words.
 */
export const withheldOfStep = (
  batch: Batch,
  lensesOf: StepLenses,
): ((stepId: string, finding: KeptFinding) => boolean) => {
  const answered = leftAnswered(batch);
  return (stepId, finding) => {
    const attempts = [...(batch.steps.get(stepId)?.attempts.keys() ?? [])];
    if (!attempts.some((attempt) => securityFinding(finding, lensesOf(stepId, attempt)))) {
      return false;
    }
    const raised = lensRounds(batch, stepId).findLast(({ ran }) =>
      roundFindings(ran).some(
        (each) => spotOf(each) === spotOf(finding) && each.why === finding.why,
      ),
    );
    // With no round that raised it, every answer at its place counts.
    return !finding.introduced || answered(stepId, raised?.attempt ?? -1, finding);
  };
};
