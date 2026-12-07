// The wind-down's events and commands (#1239), with the defaults the schemas accept: a test names
// only the field it cares about.

import type { Command } from '../../src/engine/decide.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from './events.ts';

type Started = Extract<Event, { type: 'wind_down.started' }>;
type Wind = Extract<Command, { kind: 'wind-down' }>;

/** The event of a person's wind-down: ada, from a terminal. */
export const windDownStarted = (over: Partial<Omit<Started, 'type'>> = {}): Started =>
  eventBuilders['wind_down.started'](over);

/** The event that ends a wind-down: serve stopped on it, or the next serve found it left over. */
export const windDownEnded = (): Extract<Event, { type: 'wind_down.ended' }> =>
  eventBuilders['wind_down.ended']();

/** The command a person's `foedrum wind-down` issues: ada, from a terminal. */
export const windDownCommand = (over: Partial<Omit<Wind, 'kind'>> = {}): Wind => ({
  kind: 'wind-down',
  by: 'ada',
  via: 'terminal',
  ...over,
});

/** The command serve issues as it stops, or at its start over a left-over wind-down. */
export const endWindDownCommand = (): Extract<Command, { kind: 'end-wind-down' }> => ({
  kind: 'end-wind-down',
});
