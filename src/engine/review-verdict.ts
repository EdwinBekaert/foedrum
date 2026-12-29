// Whether a pull request waits for a verdict. While the Barkeeper decides what is ready, checks
// that passed make no pull request ready by themselves: its present head also needs a verdict.
// Pure.

import type { Batch, State, Verdict } from './fold.ts';
import {
  everyCheckPassed,
  heldBesideChecks,
  latestBrief,
  latestMove,
  readyOf,
} from './merge-brief.ts';
import { headNotPushed, pushedByBatch, someoneElsePushed } from './pull-request.ts';
import type { Recipes } from './recipes.ts';

/**
 * The head of `url` as the log has it: that of the latest checks read, when someone else pushed
 * it, else the one the batch's latest push left the branch at.
 */
export const presentHead = (state: State, batch: Batch, url: string): string | undefined => {
  const checked = batch.pullRequestChecks?.[url];
  if (checked !== undefined && headNotPushed(state, batch, url)) return checked.head;
  const moved = latestMove(state, batch.id);
  return moved?.moved ?? moved?.commit;
};

/** The verdict that stands on `head` of `url`: the latest given that nothing ended. */
export const verdictOn = (batch: Batch, url: string, head: string): Verdict | undefined =>
  batch.verdicts?.findLast(
    (each) => each.pullRequest === url && each.head === head && each.ended !== true,
  );

/**
 * Whether `url` waits for verdicts: its latest merge brief was posted while the Barkeeper decides,
 * or no brief was ever posted and a verdict was given on it. A head someone else pushed gets no
 * brief of its own, so there a verdict on such a head says so too, whatever the older brief said.
 */
export const awaitsVerdict = (state: State, batch: Batch, url: string): boolean => {
  const { latest } = latestBrief(state, batch.id);
  const given = batch.verdicts?.filter((each) => each.pullRequest === url) ?? [];
  if (latest === undefined) return given.length > 0;
  if (latest.awaitsVerdict === true) return true;
  return (
    headNotPushed(state, batch, url) &&
    given.some(({ head }) => !pushedByBatch(state, batch.id, head))
  );
};

/**
 * The head of `url` that only a verdict may still be missing from: the one whose checks make it
 * ready to merge, else one someone else pushed whose every check passed while the batch is on tap
 * and nothing else holds it back. Not by its merge brief: a brief that cannot be posted holds no
 * verdict back.
 */
export const checkedHead = (
  state: State,
  batch: Batch,
  url: string,
  recipes?: Recipes,
): string | undefined => {
  const ready = readyOf(state, batch, recipes);
  if (ready?.pullRequest === url) return ready.head;
  const checked = batch.pullRequestChecks?.[url];
  // A batch a note sent back brews again, though its push has not found the branch moved yet.
  if (batch.lane.kind !== 'on_tap') return undefined;
  if (checked?.kind !== 'finished' || !headNotPushed(state, batch, url)) return undefined;
  if (!everyCheckPassed(checked.checks)) return undefined;
  // Once someone else's push is noted no round takes a recorded review on. A new review ends the
  // verdicts before it, so one that still stands was given after it and decides.
  const decided =
    someoneElsePushed(state, batch, url) && verdictOn(batch, url, checked.head) !== undefined;
  return heldBesideChecks(batch, url, checked.head, recipes, decided) ? undefined : checked.head;
};
