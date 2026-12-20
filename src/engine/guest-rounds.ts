// The guest tastings of one pull request, one batch per head it was tasted at: what a later round
// reads of the rounds before it (docs/design/recipes/defaults.md). Only a round whose brief a
// person answered post counts, since nobody was shown the others' findings.

import { type Judgement, type KeptFinding, tastingOf } from '../schemas/out-doc.ts';
import { effectKey } from './effect-key.ts';
import type { Batch, State } from './fold.ts';
import { succeededOutput } from './merge-brief-post.ts';
import { claimedPullRequestOf } from './pull-request-claims.ts';

/** A finding an earlier round left open, with the step whose Taster raised it. */
export interface CarriedFinding {
  finding: KeptFinding;
  stepId: string;
}

/** Whether a person answered `post` to the guest brief of `batch`. */
export const briefAnswered = ({ lane, stops }: Batch): boolean => {
  const stop = stops?.at(-1);
  return (
    lane.kind === 'on_tap' &&
    stop?.reason.kind === 'guest_brief' &&
    stop.resolution?.command === 'answer'
  );
};

/** GitHub names are case-insensitive. */
const pullRequestKeyOf = (batch: Batch): string | undefined =>
  claimedPullRequestOf(batch)?.url.toLowerCase();

/**
 * The rounds of `batch`'s pull request ordered before it whose brief was posted, oldest first.
 * Rack forgets the batches of one issue together, so the findings keep their numbers.
 */
const roundsBefore = (state: State, batch: Batch): Batch[] => {
  const pullRequest = pullRequestKeyOf(batch);
  if (pullRequest === undefined) return [];
  const all = [...state.batches.values()];
  return all
    .slice(
      0,
      all.findIndex(({ id }) => id === batch.id),
    )
    .filter((each) => pullRequestKeyOf(each) === pullRequest && briefAnswered(each));
};

/** Each step of `batch` whose latest attempt a Taster finished, with its report. */
const tastedSteps = (batch: Batch) =>
  [...batch.steps.keys()].flatMap((stepId) => {
    const report = tastingOf(succeededOutput(batch, stepId)?.output);
    return report === undefined ? [] : [{ stepId, report }];
  });

/**
 * What the Tasters of `batch` said of each earlier finding, by its number: `open` where any of
 * them holds it open.
 */
export const judgementsOf = (batch: Batch): Map<number, Judgement> => {
  const judged = new Map<number, Judgement>();
  for (const { report } of tastedSteps(batch)) {
    for (const each of report.earlier ?? []) {
      if (judged.get(each.id)?.state !== 'open') judged.set(each.id, each);
    }
  }
  return judged;
};

/**
 * The findings the rounds before `batch` left open, in the order its Tasters number them: a
 * finding stays until a later round judges it fixed or argued.
 */
export const carriedFindings = (state: State, batch: Batch): CarriedFinding[] => {
  let open: CarriedFinding[] = [];
  for (const round of roundsBefore(state, batch)) {
    const judged = judgementsOf(round);
    open = [
      ...open.filter((_, at) => (judged.get(at + 1)?.state ?? 'open') === 'open'),
      ...tastedSteps(round).flatMap(({ stepId, report }) =>
        report.findings.map((finding) => ({ finding, stepId })),
      ),
    ];
  }
  return open;
};

/**
 * What a later round of `batch`'s Taster starts from: the findings still open and the head a
 * Taster last read, none when each was skipped. Undefined for a first round.
 */
export const laterGuestRound = (
  state: State,
  batch: Batch,
): { findings: CarriedFinding[]; reviewed: string | undefined } | undefined => {
  const rounds = roundsBefore(state, batch);
  if (rounds.length === 0) return undefined;
  const tasted = rounds.findLast((round) => tastedSteps(round).length > 0);
  return {
    findings: carriedFindings(state, batch),
    reviewed: tasted?.claimedPullRequest?.head,
  };
};

/** The comments the briefs of the rounds before `batch` were posted as, as the ledger has them. */
export const earlierBriefComments = (state: State, batch: Batch): number[] =>
  roundsBefore(state, batch).flatMap(({ id }) => {
    const key = effectKey.encode({ batchId: id, effect: 'guest-brief' });
    const posted = state.effects.get(key) as { comment: number } | undefined;
    return posted === undefined ? [] : [posted.comment];
  });
