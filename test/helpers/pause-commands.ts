// The commands of a person's pause and continue (ADR 0202), with the defaults the schemas accept:
// a test names only the order it cares about, and none for the whole Brewery.

import type { Command } from '../../src/engine/decide.ts';

type Pause = Extract<Command, { kind: 'pause' }>;
type Continue = Extract<Command, { kind: 'continue' }>;

/** The command of `foedrum pause <issue>`, or of `pause --all` with no issue: ada, from a terminal. */
export const pauseCommand = (issue?: number, over: Partial<Omit<Pause, 'kind'>> = {}): Pause => ({
  kind: 'pause',
  ...(issue === undefined ? {} : { order: { issue } }),
  by: 'ada',
  via: 'terminal',
  ...over,
});

/** The command of `foedrum continue <issue>`, or of `continue --all` with no issue: ada, from a terminal. */
export const continueCommand = (
  issue?: number,
  over: Partial<Omit<Continue, 'kind'>> = {},
): Continue => ({
  kind: 'continue',
  ...(issue === undefined ? {} : { order: { issue } }),
  by: 'ada',
  via: 'terminal',
  ...over,
});
