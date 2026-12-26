// What the tests of the Barkeeper's picks share: `foedrum pick` typed at a stop, the engineer's
// command that ends it, and what `foedrum picks` says. Through runCli on an in-memory event store:
// no process starts.

import assert from 'node:assert/strict';
import { type CliContext, type CliResult, runCli } from '../../src/cli/run.ts';
import { stuckOptions } from '../../src/engine/decide.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventsOf, REASON } from './barkeeper.ts';
import { resolveRewindCommits } from './barkeeper-stands.ts';
import { fromBarkeeper, recipeStop, stopRecipes } from './barkeeper-stops.ts';
import { storeCliContext } from './cli-context.ts';

/** When the engineer's command is given: after every pick, which is typed at the context's time. */
export const ANSWERED = '2026-10-16T09:30:00.000Z';

/** The question for a recipe, with all a stop of questions offers: another recipe among it. */
export const recipeQuestion = (): Event[] =>
  recipeStop().map((event) =>
    event.type === 'batch.stuck' ? { ...event, options: stuckOptions(event.reason) } : event,
  );

/** `foedrum pick <argv> --reason <reason>` from the Barkeeper, over the stops' recipes. */
export const pick = (
  store: EventStore,
  argv: readonly string[],
  overrides: Partial<CliContext> = {},
  reason = REASON,
): Promise<CliResult> => fromBarkeeper(store, ['pick', ...argv], overrides, reason);

/** A pick that is accepted. */
export const picked = async (
  store: EventStore,
  argv: readonly string[],
  overrides: Partial<CliContext> = {},
  reason = REASON,
): Promise<void> => {
  const result = await pick(store, argv, overrides, reason);
  assert.equal(result.exitCode, 0, `pick ${argv.join(' ')}: ${result.stderr}`);
};

/** `foedrum <argv>` in the engineer's terminal, typed by bea, which is accepted. */
export const engineer = async (
  store: EventStore,
  argv: readonly string[],
  overrides: Partial<CliContext> = {},
): Promise<void> => {
  const context = storeCliContext(store, stopRecipes, {
    user: () => 'bea',
    now: () => new Date(ANSWERED),
    resolveRewindCommits,
    ...overrides,
  });
  const result = await runCli([...argv], context);
  assert.equal(result.exitCode, 0, `${argv.join(' ')}: ${result.stderr}`);
};

/** The comparisons of a pick with the engineer's command in `store`. */
export const comparedIn = (store: EventStore): Event[] =>
  eventsOf(store).filter((event) => (event.type as string) === 'barkeeper.compared');

/** The lines of `foedrum picks` that count a kind, sorted, `1 of 1 time` read as `times`. */
export const counted = async (store: EventStore): Promise<string[]> => {
  const result = await runCli(['picks'], storeCliContext(store, stopRecipes));
  assert.equal(result.exitCode, 0, result.stderr);
  return result.stdout
    .split('\n')
    .filter((line) => line.includes(': same as yours '))
    .map((line) => line.replace(/ time$/, ' times'))
    .sort();
};
