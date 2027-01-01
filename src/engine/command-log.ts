// The one way the command layer appends: a command is decided against every
// event committed so far, inside the write transaction that appends its events, so a second writer
// on the same store (another driver, a terminal command) can never make it decide on a stale state.

import type { Decision } from './admit.ts';
import { type Command, decide } from './decide.ts';
import type { EventStore, EventStoreTransaction } from './event-store.ts';
import { emptyState, fold, refusalKey, type State } from './fold.ts';
import { foldStore } from './fold-slices.ts';
import type { Recipes } from './recipes.ts';
import type { Repositories } from './shelf.ts';

/** Time between Conditioning and Stuck reminders: 2 days (architecture §4.3). */
export const defaultReminderMs = 2 * 24 * 3_600_000;
/** How long an Ordered batch may wait to be routed: 1 hour. */
export const defaultRoutingMs = 3_600_000;

export interface CommandLogOptions {
  store: EventStore;
  recipes: Recipes;
  /** The Brewery's repositories, read at each decision. */
  repositories?: Repositories | undefined;
  /** Default `defaultReminderMs`. */
  reminderMs?: number;
  /** Default `defaultRoutingMs`. */
  routingMs?: number;
  /**
   * The Brewery's `lessonRepeats`: a writer whose commands end or skip a proof gives it, or the list
   * those commands ask is unmarked.
   */
  lessonRepeats?: number | undefined;
  /** The Brewery, `owner/name`; a writer whose commands end an order, or are the Barkeeper's, gives it. */
  brewery?: string | undefined;
  /** Why the Barkeeper runs the commands this log issues; only a writer of its commands gives it. */
  barkeeperReason?: string | undefined;
  /** The commands this log issues are picks of the Barkeeper, recorded and not run. */
  pick?: boolean | undefined;
}

/**
 * A command, or what makes one from the reads of the transaction that appends it, such as a batch
 * lease: the command, or why there is none.
 */
export type Issuable = Command | ((tx: EventStoreTransaction) => Command | { refused: string });

export interface CommandLog {
  /** The folded state of every event committed so far. */
  state(): State;
  /**
   * Decides `command` at `now` against every event committed so far and appends its events with
   * `also`'s writes, in one transaction. A refused command appends nothing and `also` does not
   * run; only a refusal for want of a right is recorded, once until a right changes.
   */
  issue(command: Issuable, now: Date, also?: (tx: EventStoreTransaction) => void): Decision;
}

/** The command log a command of the command layer opens: it can fold the store before it is used. */
export interface FoldingCommandLog extends CommandLog {
  /** Folds what was committed since the state was last read, in slices that give the event loop back. */
  catchUp(): Promise<void>;
  /** What `issue` would decide of `command` now; it appends nothing. */
  preview(command: Command, now: Date): Decision;
}

export const createCommandLog = (options: CommandLogOptions): FoldingCommandLog => {
  const { store, recipes, reminderMs = defaultReminderMs, routingMs = defaultRoutingMs } = options;
  // The folded state, caught up with whatever was committed since it was last read.
  let folded = { state: emptyState, lastId: 0, forgets: store.forgotten() };
  // The folded state, started again from the first event when a forget since then took events from it.
  const current = () => {
    const forgets = store.forgotten();
    if (forgets !== folded.forgets) folded = { state: emptyState, lastId: 0, forgets };
    return folded;
  };
  const state = (): State => {
    const stored = store.eventsAfter(current().lastId);
    const last = stored.at(-1);
    if (last === undefined) return folded.state;
    folded = {
      ...folded,
      state: fold(
        stored.map(({ event }) => event),
        folded.state,
      ),
      lastId: last.id,
    };
    return folded.state;
  };
  const catchUp = async (): Promise<void> => {
    const { state: next, lastId } = await foldStore(store, current());
    folded = { ...folded, state: next, lastId };
  };

  const preview = (command: Command, now: Date): Decision => {
    const { lessonRepeats, brewery, barkeeperReason, pick } = options;
    const asked = {
      ...command,
      ...(barkeeperReason === undefined ? {} : { barkeeperReason }),
      ...(pick ? { pick } : {}),
    };
    return decide(state(), asked, {
      now,
      recipes,
      repositories: options.repositories,
      reminderMs,
      routingMs,
      lessonRepeats,
      brewery,
    });
  };

  const issue = (
    command: Issuable,
    now: Date,
    also: (tx: EventStoreTransaction) => void = () => {},
  ): Decision => {
    // A log that never read the store folds all of it: outside the write lock, so a long fold holds
    // no other writer up and inside the transaction only the events committed since are read.
    state();
    // The write transaction holds the store's write lock from its start, so what it reads first
    // is every committed event, and nothing else is appended before its own events.
    return store.withTransaction((tx) => {
      const made = typeof command === 'function' ? command(tx) : command;
      if ('refused' in made) return { kind: 'refused', reason: made.refused };
      const decided = preview(made, now);
      if (decided.kind === 'accepted') {
        for (const event of decided.events) tx.append(event);
        also(tx);
      } else if (decided.record && !state().refusals?.has(refusalKey(decided.record))) {
        tx.append(decided.record);
      }
      return decided;
    });
  };

  return { state, catchUp, preview, issue };
};
