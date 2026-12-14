import type { Event } from '../../src/schemas/events.ts';

export type MapEntry = Extract<Event, { type: 'system.mapped' }>['entry'];

/** The system map entry of a repository that publishes the npm package `name`. */
export const mapEntryOf = (name: string): MapEntry => ({
  manifests: [{ path: 'package.json', ecosystem: 'npm' }],
  publishes: [{ name, ecosystem: 'npm' }],
  dependsOn: [],
  modules: [],
  unreadable: [],
});
