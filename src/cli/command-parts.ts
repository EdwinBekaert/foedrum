// What the handlers of commands.ts and of the files it loads share: the result of a command, the
// read and the write of the Brewery's store, and the repository a command names.

import { createCommandLog, type FoldingCommandLog } from '../engine/command-log.ts';
import type { EventStore, StoredEvent } from '../engine/event-store.ts';
import { InvalidLogError, type State } from '../engine/fold.ts';
import type { Place } from '../engine/issue-commands.ts';
import { configuredRepositories, type Repositories } from '../engine/shelf.ts';
import { sameRepo } from '../engine/task-tree.ts';
import type { BreweryConfig } from '../schemas/brewery-config.ts';
import type { CliContext, CliResult } from './run.ts';
import { DEFAULT_LESSON_REPEATS, NAME_THE_BREWERY, storePath } from './serve-config.ts';
import { readFolded, reading } from './wait-mark.ts';

export const done = (stdout: string): CliResult => ({ exitCode: 0, stdout, stderr: '' });

export const failed = (command: string, message: string): CliResult => ({
  exitCode: 1,
  stdout: '',
  stderr: `foedrum ${command}: ${message}\n`,
});

/**
 * The `lessonRepeats` foedrum.jsonc gives, or undefined while it cannot be read: a skip or an answer
 * of a held proof asks its list, and serve marks that list by the same setting.
 */
const lessonRepeatsOf = ({ config }: CliContext): number | undefined => {
  try {
    return config().lessonRepeats ?? DEFAULT_LESSON_REPEATS;
  } catch {
    return undefined;
  }
};

/** The Brewery foedrum.jsonc names; none while it cannot be read. */
const breweryIn = ({ config }: CliContext): string | undefined => {
  try {
    return config().brewery;
  } catch {
    return undefined;
  }
};

/** The repositories foedrum.jsonc names; none while it cannot be read. */
export const repositoriesOf = ({ config }: Pick<CliContext, 'config'>): Repositories => {
  try {
    return configuredRepositories(config());
  } catch {
    return [];
  }
};

// Reads every event of the Brewery's store and folds them; one line when there is no store (or
// `none`, for a command that has an answer without one) or the fold refuses the log. Never writes.
// The store closes once `show` is done.
export const readBrewery = async (
  command: string,
  { cwd, openStore, mark }: CliContext,
  show: (
    events: readonly StoredEvent[],
    state: State,
    store: EventStore,
  ) => CliResult | Promise<CliResult>,
  /** An answer that costs something to make is given as the call that makes it. */
  none?: CliResult | (() => Promise<CliResult>),
): Promise<CliResult> => {
  const path = storePath(cwd);
  const store = openStore(path);
  if (store === undefined) {
    if (typeof none === 'function') return none();
    return none ?? failed(command, `no event store at ${path}`);
  }
  try {
    let events: StoredEvent[];
    let state: State;
    try {
      // The mark is cleared before `show` answers.
      ({ events, state } = await readFolded(mark, store));
    } catch (error) {
      if (error instanceof InvalidLogError) return failed(command, error.message);
      throw error;
    }
    return await show(events, state, store);
  } finally {
    store.close();
  }
};

// Runs `use` on the command log of the Brewery's store, opened for writing and closed after, once
// the log has folded every event under the mark; one line when there is no store or the fold
// refuses the log. Never creates a store.
export const writeBrewery = async (
  command: string,
  context: CliContext,
  use: (log: FoldingCommandLog, store: EventStore) => Promise<CliResult>,
): Promise<CliResult> => {
  const { cwd, openWritableStore, recipes, mark } = context;
  const path = storePath(cwd);
  const store = openWritableStore(path);
  if (store === undefined) return failed(command, `no event store at ${path}`);
  try {
    const log = createCommandLog({
      store,
      recipes: recipes(),
      repositories: repositoriesOf(context),
      lessonRepeats: lessonRepeatsOf(context),
      brewery: breweryIn(context),
      barkeeperReason: context.barkeeperReason,
      pick: context.picking,
    });
    await reading(mark, () => log.catchUp());
    return await use(log, store);
  } catch (error) {
    if (error instanceof InvalidLogError) return failed(command, error.message);
    throw error;
  } finally {
    store.close();
  }
};

/** The repository foedrum.jsonc names with `alias`, by `owner/name`, or that there is none. */
export const repositoryOf = (
  alias: string,
  config: BreweryConfig,
):
  | { repo: string; intake: BreweryConfig['repositories'][string]['intake'] }
  | { refused: string } => {
  const found = Object.entries(config.repositories).find(
    ([, repository]) => repository.alias === alias,
  );
  if (found === undefined)
    return { refused: `foedrum.jsonc names no repository with the alias ${alias}` };
  const [repo, { intake }] = found;
  return { repo, intake };
};

/**
 * The repository a command on issues names: the Brewery's without an alias. An alias may name the
 * Brewery itself, whose issue is the same ticket as by its number: both give the same place.
 */
export const placeOf = (
  alias: string | undefined,
  config: BreweryConfig,
): Place | { refused: string } => {
  const { brewery } = config;
  if (alias !== undefined) {
    const found = repositoryOf(alias, config);
    if ('refused' in found) return found;
    const { repo, intake } = found;
    if (!sameRepo(repo, brewery ?? '')) {
      return { host: repo, repo, alias, intake: intake?.labels ?? [] };
    }
  }
  if (brewery === undefined) return { refused: NAME_THE_BREWERY };
  const own = Object.entries(config.repositories).find(([repo]) => sameRepo(repo, brewery))?.[1];
  return { host: brewery, intake: own?.intake?.labels ?? [] };
};
