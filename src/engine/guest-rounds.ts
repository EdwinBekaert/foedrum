// The guest tastings of one pull request, one batch per head it was tasted at: what a later round
// reads of the rounds before it (docs/design/recipes/defaults.md). Only a round whose brief a
// person answered post counts, since nobody was shown the others' findings.

import { type Judgement, type KeptFinding, tastingOf } from '../schemas/out-doc.ts';
import { GuestBrief } from '../schemas/status-comment.ts';
import type { BatchEffectKey } from '../schemas/store.ts';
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

/** The rounds of `batch`'s pull request ordered before and after it, each oldest first. */
const roundsAround = (state: State, batch: Batch): { before: Batch[]; after: Batch[] } => {
  const pullRequest = pullRequestKeyOf(batch);
  if (pullRequest === undefined) return { before: [], after: [] };
  const rounds = [...state.batches.values()].filter(
    (each) => pullRequestKeyOf(each) === pullRequest,
  );
  const at = rounds.findIndex(({ id }) => id === batch.id);
  return { before: rounds.slice(0, at), after: rounds.slice(at + 1) };
};

/**
 * The rounds before `batch` whose brief a person answered post. Rack forgets the batches of one
 * issue together, so the findings keep their numbers.
 */
const roundsBefore = (state: State, batch: Batch): Batch[] =>
  roundsAround(state, batch).before.filter(briefAnswered);

/** The effect that comments the guest brief of `batchId`. */
export const guestBriefKey = (batchId: string): BatchEffectKey => ({
  batchId,
  effect: 'guest-brief',
});

/** The effect by which the later round `batchId` hides an earlier brief, posted as `comment`. */
export const guestBriefHiddenKey = (batchId: string, comment: number): BatchEffectKey => ({
  batchId,
  effect: `guest-brief.hidden.${comment}`,
});

/** The comment the brief of `batchId` was posted as, when the ledger has it. */
const briefComment = (state: State, batchId: string): number | undefined => {
  const key = effectKey.encode(guestBriefKey(batchId));
  if (!state.effects.has(key)) return undefined;
  const recorded = GuestBrief.safeParse(state.effects.get(key));
  if (!recorded.success) throw new Error(`The ledger's ${key} is not a guest brief`);
  return recorded.data.comment;
};

/** Whether a person answered `post` to the guest brief of `batch` and the ledger has its comment. */
export const briefPosted = (state: State, batch: Batch): boolean =>
  briefAnswered(batch) && briefComment(state, batch.id) !== undefined;

/** Whether a later round's brief is posted, which leaves the brief of `batch` stale. */
export const laterBriefPosted = (state: State, batch: Batch): boolean =>
  roundsAround(state, batch).after.some(({ id }) => briefComment(state, id) !== undefined);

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
const judgementsOf = (batch: Batch): Map<number, Judgement> => {
  const judged = new Map<number, Judgement>();
  for (const { report } of tastedSteps(batch)) {
    for (const each of report.earlier ?? []) {
      if (judged.get(each.id)?.state !== 'open') judged.set(each.id, each);
    }
  }
  return judged;
};

/** A finding an earlier round left open, with what a later round says of it. */
export interface Outcome extends CarriedFinding {
  state: Judgement['state'];
  reason: string | undefined;
}

/**
 * What the Tasters of `batch` made of each of `findings`, numbered as their input lists them: one
 * none of them judged is still open.
 */
export const outcomesOf = (findings: readonly CarriedFinding[], batch: Batch): Outcome[] => {
  const judged = judgementsOf(batch);
  return findings.map((carried, at) => {
    const judgement = judged.get(at + 1);
    return { ...carried, state: judgement?.state ?? 'open', reason: judgement?.reason };
  });
};

/**
 * The findings the rounds before `batch` left open, in the order its Tasters number them: a
 * finding stays until a later round judges it fixed or argued.
 */
export const carriedFindings = (state: State, batch: Batch): CarriedFinding[] => {
  let open: CarriedFinding[] = [];
  for (const round of roundsBefore(state, batch)) {
    open = [
      ...outcomesOf(open, round).filter(({ state }) => state === 'open'),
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
  roundsBefore(state, batch).flatMap(({ id }) => briefComment(state, id) ?? []);
