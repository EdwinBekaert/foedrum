// What a fix round of a brewer that writes the pull request's sections, the Cellarman, Dry-hop's
// polish or the Nipper, reads of the sections its earlier attempts wrote (and of the findings the
// Nipper left unfixed), so that it returns them updated for the batch's whole change.

import {
  type PullRequestSections,
  placeOf,
  pullRequestSectionsOf,
  type UnfixedFinding,
  unfixedOf,
} from '../schemas/out-doc.ts';
import type { Batch } from './fold.ts';

/** The `earlier-sections` input of an attempt, and the text its brewer reads. */
export interface EarlierSectionsInput {
  /** The attempt of the step whose sections the text holds. */
  attempt: number;
  text: string;
}

/** The sections as Markdown, a heading for each one the attempt wrote. */
const textOf = ({ howItWorks, seeIt, beforeAfter }: PullRequestSections): string =>
  [
    ...(howItWorks === undefined ? [] : [`## How it works\n\n${howItWorks}`]),
    ...(seeIt === undefined ? [] : [`## See it\n\n${seeIt}`]),
    ...(beforeAfter.length === 0
      ? []
      : [
          `## Before and after\n\n${beforeAfter
            .map(({ case: each, before, after }) => `- ${each}: before: ${before}; after: ${after}`)
            .join('\n')}`,
        ]),
  ].join('\n\n');

/** The attempts of `stepId` before attempt `before` that succeeded, latest first, with their out docs. */
const succeededBefore = (
  batch: Batch,
  stepId: string,
  before: number,
): { attempt: number; output: unknown }[] =>
  [...(batch.steps.get(stepId)?.attempts.values() ?? [])]
    .reverse()
    .flatMap((each) =>
      each.attempt < before && each.phase === 'finished' && each.outcome.kind === 'succeeded'
        ? [{ attempt: each.attempt, output: each.outcome.output }]
        : [],
    );

/**
 * The sections of the latest attempt of `stepId` in `batch` before attempt `before` that succeeded
 * and wrote any, with that attempt's number: what the pull request shows. Undefined
 * when none did.
 */
export const latestSections = (
  batch: Batch,
  stepId: string,
  before = Number.POSITIVE_INFINITY,
): { attempt: number; sections: PullRequestSections } | undefined => {
  for (const { attempt, output } of succeededBefore(batch, stepId, before)) {
    const sections = pullRequestSectionsOf(output);
    if (sections !== undefined) return { attempt, sections };
  }
  return undefined;
};

/**
 * The findings a nip left unfixed in the latest attempt of `stepId` before attempt `before` that
 * succeeded: that attempt's list holds the whole change, so an earlier one is not read. Undefined
 * when it listed none.
 */
const latestUnfixed = (
  batch: Batch,
  stepId: string,
  before: number,
): { attempt: number; unfixed: readonly UnfixedFinding[] } | undefined => {
  const [latest] = succeededBefore(batch, stepId, before);
  if (latest === undefined) return undefined;
  const unfixed = unfixedOf(latest.output);
  return unfixed.length === 0 ? undefined : { attempt: latest.attempt, unfixed };
};

/** The findings as Markdown under their heading, a line each. */
const unfixedText = (unfixed: readonly UnfixedFinding[]): string =>
  `## Findings not fixed\n\n${unfixed
    .map((each) => `- ${placeOf(each)} (${each.severity}): ${each.finding} Not fixed: ${each.why}`)
    .join('\n')}`;

/**
 * The `earlier-sections` input of attempt `attempt` of `stepId` in `batch`: the sections of the
 * latest attempt of that step before it that succeeded and wrote any, and the findings a nip's
 * latest such attempt left unfixed. Undefined when there are neither.
 */
export const earlierSectionsInput = (
  batch: Batch,
  stepId: string,
  attempt: number,
): EarlierSectionsInput | undefined => {
  const earlier = latestSections(batch, stepId, attempt);
  const left = latestUnfixed(batch, stepId, attempt);
  if (earlier === undefined && left === undefined) return undefined;
  return {
    attempt: Math.max(earlier?.attempt ?? 0, left?.attempt ?? 0),
    text: [
      ...(earlier === undefined ? [] : [textOf(earlier.sections)]),
      ...(left === undefined ? [] : [unfixedText(left.unfixed)]),
    ].join('\n\n'),
  };
};
