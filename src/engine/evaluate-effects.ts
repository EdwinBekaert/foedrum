// The ledger's effects of evaluating the text of a mixed change, one set per task tree
// the batch brewed: the files its change touches, the handover of the text, and the wait for the
// evaluation issue. The openPullRequest action and the Brewery's host read the same keys.

import { messageOf } from '../platform/errors.ts';
import type { BatchEffectKey } from '../schemas/store.ts';
import { z } from '../schemas/zod.ts';
import { effectKey } from './effect-key.ts';
import type { State } from './fold.ts';

/** The effect that reads which files the change of the task tree at `revision` touches. */
export const changesKey = (batchId: string, revision: string): BatchEffectKey => ({
  batchId,
  effect: `evaluate.changes.${revision}`,
});

/** The effect that hands the text of the task tree at `revision` to an evaluation issue. */
export const evaluateKey = (batchId: string, revision: string): BatchEffectKey => ({
  batchId,
  effect: `evaluate.${revision}`,
});

const WAIT = 'evaluate.wait.';

/**
 * The effect that is applied once the wait for the evaluation of the task tree at `revision` is
 * over: its issue closed, or it ended without a merge.
 */
export const waitKey = (batchId: string, revision: string): BatchEffectKey => ({
  batchId,
  effect: `${WAIT}${revision}`,
});

export const isWaitKey = ({ effect }: { effect: string }): boolean => effect.startsWith(WAIT);

/**
 * What the wait effect throws when the wait is over but the batch's own text could not be put back:
 * a failed effect, against which the step's deadline runs again.
 */
export class EvaluationOver extends Error {
  constructor(cause: unknown) {
    super(messageOf(cause), { cause });
  }
}

/**
 * What the wait effect throws while the evaluation issue is open: nothing is recorded, so the key is
 * due again at the next pass. A person's wait, so the driver never counts it as a failure.
 */
export class AwaitsEvaluation extends Error {
  readonly issue: number;

  constructor(issue: number) {
    super(`the order waits for its evaluation issue #${issue} to be closed`);
    this.issue = issue;
  }
}

/** What the ledger keeps of the files a change touches: where it starts and ends, and its files. */
export const Changes = z.strictObject({
  /** The commit the change starts from: the base the batch started at or merged last. */
  since: z.string().min(1),
  /** The tip of the task tree. */
  commit: z.string().min(1),
  files: z.array(z.string().min(1)),
  /** The text files among them that need the code of this change; left out when there are none. */
  needing: z.array(z.string().min(1)).exactOptional(),
});
export type Changes = z.infer<typeof Changes>;

/** What the ledger keeps of a handover: the evaluation issue's number. */
export const Evaluated = z.strictObject({ issue: z.int().positive() });
export type Evaluated = z.infer<typeof Evaluated>;

/**
 * Each handover the ledger records, as the batch that made it and the evaluation issue it opened.
 * The key's text is tested before its result is read, so the scan stays cheap.
 */
export function* handovers(state: State): Generator<{ batchId: string; issue: number }> {
  for (const [key, result] of state.effects) {
    if (!key.includes('"evaluate.')) continue;
    const handed = Evaluated.safeParse(result);
    if (handed.success) yield { batchId: effectKey.decode(key).batchId, issue: handed.data.issue };
  }
}

/** The batch whose handover opened the evaluation issue `issue`, or undefined when the ledger records none. */
export const handedOverBy = (state: State, issue: number): string | undefined => {
  for (const handover of handovers(state)) if (handover.issue === issue) return handover.batchId;
  return undefined;
};
