// The small fixes of a batch, read from the ledger (schemas/fix.ts).

import { FixAnswer, FixChange, FixEnd, FixOrder } from '../schemas/fix.ts';
import type { z } from '../schemas/zod.ts';
import { effectKey, numberedEffects } from './effect-key.ts';
import type { State } from './fold.ts';

/** A small fix of a pull request, and where it stands. */
export interface Fix extends z.infer<typeof FixOrder> {
  /** Its number in the batch, counted from 1. */
  n: number;
  /** The try it is at: a refused change is tried once more. */
  time: 1 | 2;
  /** Why the first try's change was refused. */
  refused?: string;
  /** serve started the present try, which is never started again. */
  started: boolean;
  /** The present try's change. */
  change?: z.infer<typeof FixChange>;
  approved: boolean;
  end?: FixEnd;
}

/** The effect of the batch's `n`th fix: its order, or `what` of it. */
export const fixKey = (batchId: string, n: number, what?: string) => ({
  batchId,
  effect: what === undefined ? `fix.${n}` : `fix.${n}.${what}`,
});

const fixOf = (
  state: State,
  batchId: string,
  ordered: z.infer<typeof FixOrder>,
  n: number,
): Fix => {
  const read = <T>(what: string, schema: z.ZodType<T>): T | undefined => {
    const recorded = state.effects.get(effectKey.encode(fixKey(batchId, n, what)));
    return recorded === undefined ? undefined : schema.parse(recorded);
  };
  const first = read('answer.1', FixAnswer);
  const refused = first?.why;
  const time = refused === undefined ? 1 : 2;
  const answer = time === 1 ? first : read('answer.2', FixAnswer);
  const change = read(`change.${time}`, FixChange);
  // A second refusal ends the fix with no record of its own.
  const twice =
    time === 2 && answer?.why !== undefined
      ? { kind: 'unpushed' as const, why: `its change was refused twice: ${answer.why}` }
      : undefined;
  const end = read('end', FixEnd) ?? twice;
  return {
    ...ordered,
    n,
    time,
    started: state.effects.has(effectKey.encode(fixKey(batchId, n, `try.${time}`))),
    approved: answer !== undefined && answer.why === undefined,
    ...(refused === undefined ? {} : { refused }),
    ...(change === undefined ? {} : { change }),
    ...(end === undefined ? {} : { end }),
  };
};

/** The fixes of the batch `batchId`, in the order they were ordered. */
export const fixesOf = (state: State, batchId: string): Fix[] =>
  numberedEffects(state, (n) => fixKey(batchId, n), FixOrder, 'the order of a fix').map(
    (ordered, at) => fixOf(state, batchId, ordered, at + 1),
  );

/** The fixes of the batch `batchId` that were pushed. */
export const pushedFixes = (state: State, batchId: string) =>
  fixesOf(state, batchId).flatMap(({ end, ...fix }) =>
    end?.kind === 'pushed' ? [{ ...fix, end }] : [],
  );

/** The latest fix of `pullRequest` that has not ended. */
export const openFix = (state: State, batchId: string, pullRequest: string): Fix | undefined =>
  fixesOf(state, batchId).findLast(
    (fix) => fix.pullRequest === pullRequest && fix.end === undefined,
  );

/** Whether `commit` is a small fix of the batch that was approved, so it is the one to be pushed. */
export const approvedFix = (state: State, batchId: string, commit: string | undefined): boolean =>
  fixesOf(state, batchId).some((fix) => fix.approved && fix.change?.commit === commit);
