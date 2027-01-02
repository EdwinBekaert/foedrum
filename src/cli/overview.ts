// `foedrum barkeeper --json`: what waits on the engineer, what the Barkeeper decided, what is
// brewing, the open pull requests and the rights, read from the event log, the held tickets from
// GitHub and the agents' standing (docs/design/humans/commands.md).

import { learnedPullRequests } from '../engine/approved-plan.ts';
import { rightOf } from '../engine/barkeeper.ts';
import { orderName, orderSaid } from '../engine/claim-orders.ts';
import type { StoredEvent } from '../engine/event-store.ts';
import type { Batch, State } from '../engine/fold.ts';
import { same } from '../engine/issue-claims.ts';
import { pullRequestsOf } from '../engine/open-pull-requests-input.ts';
import { issueUrl } from '../engine/order-changes.ts';
import { NEEDS_REFINEMENT } from '../engine/plan-issues.ts';
import { messageOf } from '../platform/errors.ts';
import { RightKind } from '../schemas/events.ts';
import type { Standing } from './agent-standing.ts';
import { overviewSteps } from './hand-steps.ts';
import type { CliContext } from './run.ts';

/** Where the held tickets are read: the Brewery's settings and its issues on GitHub. */
interface HeldSource {
  config: CliContext['config'];
  queue: (
    ...given: Parameters<CliContext['queue']>
  ) => Pick<ReturnType<CliContext['queue']>, 'tracker'>;
}

/** A Brewery issue a person must settle before it is brewed. */
interface HeldTicket {
  number: number;
  title: string | undefined;
  url: string;
  notReady: string | undefined;
  /** Empty: every entry of `waits` has its questions, and a ticket's open point is `notReady`. */
  questions: string[];
  /** Its open blockers; absent when they could not be read. */
  blockedBy?: { number: number; url: string }[];
}

/** The held tickets, and what of them could not be read. */
export interface HeldRead {
  held: HeldTicket[];
  unread: string[];
}

/** How many tickets' blockers are read at once: each read is a `gh` process. */
const BLOCKER_READS = 10;

export const readHeldTickets = async ({ config, queue }: HeldSource): Promise<HeldRead> => {
  const held: HeldTicket[] = [];
  const unread: string[] = [];
  try {
    const settings = config();
    const { brewery } = settings;
    if (brewery === undefined) throw new Error('foedrum.jsonc names no brewery');
    const { tracker } = queue(settings);
    // Every open issue: a label GitHub spells in another case holds its ticket too.
    const tickets = (await tracker.issues(brewery)).filter(
      ({ pullRequest, labels }) =>
        !pullRequest && labels.some((label) => same(label, NEEDS_REFINEMENT)),
    );
    const read = async ({ number, title, notReady, blockedBy }: (typeof tickets)[number]) => {
      const ticket = { number, title, url: issueUrl(brewery, number), notReady, questions: [] };
      try {
        const blockers = blockedBy === 0 ? [] : await tracker.blockers(brewery, number);
        const open = blockers
          .filter(({ state }) => state === 'open')
          .map((on) => ({ number: on.number, url: issueUrl(on.repo, on.number) }));
        return { ticket: { ...ticket, blockedBy: open } };
      } catch (error) {
        return { ticket, why: `the blockers of ${brewery}#${number}: ${messageOf(error)}` };
      }
    };
    for (let at = 0; at < tickets.length; at += BLOCKER_READS) {
      for (const { ticket, why } of await Promise.all(
        tickets.slice(at, at + BLOCKER_READS).map(read),
      )) {
        held.push(ticket);
        if (why !== undefined) unread.push(why);
      }
    }
  } catch (error) {
    unread.push(`the held tickets: ${messageOf(error)}`);
  }
  return { held, unread };
};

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

export const overviewOf = (
  events: readonly StoredEvent[],
  state: State,
  { held, unread }: HeldRead,
  agents?: Standing,
) => {
  const batches = [...state.batches.values()];
  const of = (batch: Batch) => ({ batch: batch.id, order: orderName(state, batch) });
  const decided = newestDecisions(events);
  return {
    waits: [
      ...batches.flatMap((batch) => {
        if (batch.lane.kind !== 'stuck') return [];
        const { reason, options } = batch.lane;
        const questions = reason.kind === 'needs_input' ? reason.questions.map(({ q }) => q) : [];
        return [{ ...of(batch), stop: reason.kind, options, questions }];
      }),
      ...held,
      // Each with no questions, as a held ticket: every entry of `waits` has them.
      ...(agents?.waiting ?? []).map((each) => ({ ...each, questions: [] as string[] })),
    ],
    ...(unread.length === 0 ? {} : { heldUnread: unread.join('; ') }),
    ...(agents === undefined || agents.out.length === 0 ? {} : { agentsOut: agents.out }),
    ...(agents?.unread === undefined ? {} : { agentsUnread: agents.unread }),
    ...overviewSteps(state),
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
