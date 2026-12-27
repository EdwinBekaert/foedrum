// `foedrum barkeeper --json`: what waits on the engineer, what the Barkeeper decided, what is
// brewing, the open pull requests and the rights, read from the event log alone
// (docs/design/humans/commands.md).

import { learnedPullRequests } from '../engine/approved-plan.ts';
import { rightOf } from '../engine/barkeeper.ts';
import { orderName, orderSaid } from '../engine/claim-orders.ts';
import type { StoredEvent } from '../engine/event-store.ts';
import type { Batch, State } from '../engine/fold.ts';
import { pullRequestsOf } from '../engine/open-pull-requests-input.ts';
import { RightKind } from '../schemas/events.ts';

/**
 * The pull requests of `batch` with no recorded end, the one it brews a round for and a learning
 * batch's included.
 */
const openPullRequests = (state: State, batch: Batch): string[] => {
  if (batch.lane.kind === 'cancelled') return [];
  return [...pullRequestsOf(state, batch), ...learnedPullRequests(batch)].filter(
    (url) => batch.pullRequestEnds?.[url] === undefined,
  );
};

/** The Barkeeper's decisions of `events`, the newest first. */
export const newestDecisions = (events: readonly StoredEvent[]) =>
  events
    .flatMap(({ event }) => (event.type === 'barkeeper.decided' ? [event] : []))
    .toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at));

// The notes only grow, and each later session reads them.
export const MOST_NOTES = 30;

/** The newest notes of the Barkeeper, the newest first; of two of one time the later in the log. */
export const newestNotes = (events: readonly StoredEvent[]) =>
  events
    .flatMap(({ event }) => (event.type === 'barkeeper.noted' ? [event] : []))
    .reverse()
    .toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, MOST_NOTES);

// The log only grows, and the side view reads the overview at each refresh.
export const MOST_DECIDED = 20;

export const overviewOf = (events: readonly StoredEvent[], state: State) => {
  const batches = [...state.batches.values()];
  const of = (batch: Batch) => ({ batch: batch.id, order: orderName(state, batch) });
  const decided = newestDecisions(events);
  return {
    waits: batches.flatMap((batch) => {
      if (batch.lane.kind !== 'stuck') return [];
      const { reason, options } = batch.lane;
      const questions = reason.kind === 'needs_input' ? reason.questions.map(({ q }) => q) : [];
      return [{ ...of(batch), stop: reason.kind, options, questions }];
    }),
    decided: decided.slice(0, MOST_DECIDED).map(({ order, command, answer, reason, by, at }) => ({
      order: order === 'all' ? order : orderSaid(state, order),
      command,
      answer,
      reason,
      by,
      at,
    })),
    moreDecided: Math.max(0, decided.length - MOST_DECIDED),
    brewing: batches.filter(({ lane }) => lane.kind === 'brewing').map(of),
    pullRequests: batches.flatMap((batch) =>
      openPullRequests(state, batch).map((url) => ({ ...of(batch), url })),
    ),
    rights: RightKind.options.flatMap((kind) => {
      const held = rightOf(state, kind);
      return held === undefined ? [] : [{ kind, by: held.by, since: held.at }];
    }),
  };
};

export type Overview = ReturnType<typeof overviewOf>;
