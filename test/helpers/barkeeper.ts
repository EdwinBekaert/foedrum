// What the tests of the Barkeeper share: its surface, the kinds the engineer may hand over, and a
// log seeded with events the schema takes.

import assert from 'node:assert/strict';
import type { EventStore } from '../../src/engine/event-store.ts';
import { Event, type Surface } from '../../src/schemas/events.ts';
import { rightGrantedEvent } from './events.ts';

/** The Barkeeper's surface; a cast while `Surface` does not name it. */
export const BARKEEPER = 'barkeeper' as string as Surface;

/** The kinds of what is done at a stop or on an order, which a seeded log hands over together. */
export const KINDS = [
  'recipe',
  'findings',
  'questions',
  'verdict',
  'evaluation',
  'brief',
  'cancel',
  'skip',
  'plan',
  'gate',
  'retry',
  'rewind',
  'pause',
] as const;
/**
 * The kinds no batch waits for: the counts of foedrum.jsonc, small work for the Nipper, what is
 * done to issues and a pull request sent back.
 */
export const MORE_KINDS = [
  'settings',
  'nipper',
  'group',
  'file',
  'label',
  'close',
  'send-back',
  'fix',
  'size',
  'milestone',
] as const;
/** Every kind the engineer may hand over. */
export const ALL_KINDS = [...KINDS, ...MORE_KINDS] as const;
export type Kind = (typeof ALL_KINDS)[number];

/** The reason a command of the Barkeeper gives. */
export const REASON = 'the check is flaky';
/** What a command the engine gets carries for that reason. */
export const because = { barkeeperReason: REASON } as const;

/** A grant of each of `kinds`. */
export const grantsOf = (kinds: readonly Kind[]): Event[] =>
  kinds.map((kind) => rightGrantedEvent({ kind }));

/** A grant of every kind but `kind`. */
export const grantsBut = (kind: Kind): Event[] => grantsOf(KINDS.filter((each) => each !== kind));

/** Fails as an assertion on a type the schema lacks, before code that would throw on it. */
export const schemaTakes = (events: readonly Event[]): void => {
  for (const event of events) {
    assert.ok(Event.safeParse(event).success, `the schema takes no ${event.type}`);
  }
};

/** Appends `events`, each checked first. */
export const append = (store: EventStore, events: readonly Event[]): void => {
  schemaTakes(events);
  store.withTransaction((tx) => {
    for (const event of events) tx.append(event);
  });
};

/** The events of `store`, without their ids. */
export const eventsOf = (store: EventStore): Event[] =>
  store.eventsAfter(0).map(({ event }) => event);
