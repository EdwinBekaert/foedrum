// `foedrum barkeeper`: what waits on the engineer, what the Barkeeper decided, what is brewing, the
// open pull requests and the rights, read from the event log alone
// (docs/design/humans/commands.md).

import { rightOf } from '../engine/barkeeper.ts';
import { orderName, orderSaid } from '../engine/claim-orders.ts';
import type { StoredEvent } from '../engine/event-store.ts';
import { type Batch, type State, unendedPullRequests } from '../engine/fold.ts';
import { openedPullRequest } from '../engine/pull-request.ts';
import { RightKind } from '../schemas/events.ts';

/** The pull requests of `batch` with no recorded end, the one it brews a round for included. */
const openPullRequests = (state: State, batch: Batch): string[] => {
  if (batch.lane.kind === 'cancelled') return [];
  const opened = openedPullRequest(state, batch.id);
  const urls = new Set([...unendedPullRequests(batch), ...(opened === undefined ? [] : [opened])]);
  return [...urls].filter((url) => batch.pullRequestEnds?.[url] === undefined);
};

export const overviewOf = (events: readonly StoredEvent[], state: State) => {
  const batches = [...state.batches.values()];
  const of = (batch: Batch) => ({ batch: batch.id, order: orderName(state, batch) });
  return {
    waits: batches.flatMap((batch) => {
      if (batch.lane.kind !== 'stuck') return [];
      const { reason, options } = batch.lane;
      const questions = reason.kind === 'needs_input' ? reason.questions.map(({ q }) => q) : [];
      return [{ ...of(batch), stop: reason.kind, options, questions }];
    }),
    decided: events
      .flatMap(({ event }) => (event.type === 'barkeeper.decided' ? [event] : []))
      .toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at))
      .map(({ order, command, answer, reason, by, at }) => ({
        order: order === 'all' ? order : orderSaid(state, order),
        command,
        answer,
        reason,
        by,
        at,
      })),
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

const HEADS = {
  waits: 'Waits on you',
  decided: 'Decided by the Barkeeper',
  brewing: 'Brewing',
  pullRequests: 'Open pull requests',
  rights: 'Rights handed over',
} as const;

/** The overview as lines: each list's count, then one line for each of its entries. */
export const overviewText = (overview: Overview): string =>
  Object.entries(HEADS)
    .flatMap(([list, head]) => {
      const entries = overview[list as keyof Overview];
      return [
        `${head}: ${entries.length}`,
        ...entries.map(
          (entry) => `  ${Object.values(entry).flat().join('  ').replace(/\s+/g, ' ').trim()}`,
        ),
      ];
    })
    .map((line) => `${line}\n`)
    .join('');
