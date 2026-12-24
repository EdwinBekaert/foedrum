// What the tests of the Barkeeper share: its surface, the kinds the engineer may hand over, and a
// log seeded with events the schema takes.

import assert from 'node:assert/strict';
import type { EventStore } from '../../src/engine/event-store.ts';
import { Event, type Surface } from '../../src/schemas/events.ts';
import { rightGrantedEvent } from './events.ts';

/** The Barkeeper's surface; a cast while `Surface` does not name it. */
export const BARKEEPER = 'barkeeper' as string as Surface;

/** Every kind the engineer may hand over. */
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
export type Kind = (typeof KINDS)[number];

/** A grant of each of `kinds`. */
export const grantsOf = (kinds: readonly Kind[]): Event[] =>
  kinds.map((kind) => rightGrantedEvent({ kind }));

/** A grant of every kind but `kind`. */
export const grantsBut = (kind: Kind): Event[] => grantsOf(KINDS.filter((each) => each !== kind));

/** Appends `events`, each checked first, so a type the schema lacks fails as an assertion. */
export const append = (store: EventStore, events: readonly Event[]): void => {
  for (const event of events) {
    assert.ok(Event.safeParse(event).success, `the schema takes no ${event.type}`);
  }
  store.withTransaction((tx) => {
    for (const event of events) tx.append(event);
  });
};

/** The events of `store`, without their ids. */
export const eventsOf = (store: EventStore): Event[] =>
  store.eventsAfter(0).map(({ event }) => event);
