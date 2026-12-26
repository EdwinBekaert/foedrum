// What differs between two setups of serve, one line each: the settings by their names, a file by
// the recipe, brewer, lens, rule or test map it is. An agent's settings hold its login and the notify
// command an address that can be secret, so of these only which changed is said
// (docs/design/recipes/configuration.md).

import { dirname } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isObject } from '../checks/citations.ts';
import { rolesOf } from '../engine/roles.ts';
import { findSecrets } from '../formats/secrets.ts';
import type { BreweryConfig } from '../schemas/brewery-config.ts';
import type { Agent } from '../schemas/models.ts';
import { mergedModels, readBreweryConfig, type ServeSetup } from './serve-config.ts';
import { BREWERY_FOLDERS } from './setup-files.ts';

interface Difference {
  path: string;
  from: unknown;
  to: unknown;
}

/** The settings that differ, each by its path: maps are walked, anything else is compared whole. */
const differences = (from: unknown, to: unknown, path = ''): Difference[] => {
  if (isDeepStrictEqual(from, to)) return [];
  if (!isObject(from) || !isObject(to)) return [{ path, from, to }];
  return [...new Set([...Object.keys(from), ...Object.keys(to)])].flatMap((key) =>
    differences(from[key], to[key], path === '' ? key : `${path}.${key}`),
  );
};

const shown = (value: unknown): string => {
  if (value === undefined) return 'none';
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && value.every((each) => typeof each === 'string')) {
    return value.join(', ');
  }
  return JSON.stringify(value);
};

/** `path old -> new`, without the values when they look like a secret. */
const changed = ({ path, from, to }: Difference): string => {
  const line = `${path} ${shown(from)} -> ${shown(to)}`;
  return findSecrets(line, () => false).length === 0 ? line : `${path} changed`;
};

const configOf = (setup: ServeSetup): BreweryConfig =>
  // The checkout, two folders above its store, names a missing file, which a setup never has.
  readBreweryConfig(setup.files.config, dirname(dirname(setup.store)));

/** What only a restart changes, as the files name it. */
const boundAtStart = (setup: ServeSetup) => ({
  brewery: setup.brewery,
  githubApi: configOf(setup).githubApi,
  workRoot: setup.workRoot,
  keepAwake: setup.keepAwake,
  repositories: Object.fromEntries(
    setup.repositories.map(({ repo, source, base, alias, clone }) => [
      repo,
      { source, base, alias, clone },
    ]),
  ),
});

/**
 * The settings a running serve takes over, but the two counts, which are worded on their own. A
 * setting with a default is compared by what serve works with, not by what the file leaves out.
 */
const takenOver = (setup: ServeSetup, repos: readonly string[]) => {
  const {
    $schema,
    brewery,
    githubApi,
    keepAwake,
    concurrency,
    checkConcurrency,
    repositories,
    ...rest
  } = configOf(setup);
  return {
    ...rest,
    agent: setup.agent,
    ...rolesOf(configOf(setup)),
    webAccess: setup.webAccess,
    openOrders: setup.intake.openOrders,
    lessonRepeats: setup.lessonRepeats,
    quietHours: setup.notify?.quietHours,
    repositories: Object.fromEntries(
      repos.map((repo) => {
        const { source, base, alias, ...fields } = { ...repositories[repo] };
        return [repo, fields];
      }),
    ),
  };
};

// A setup's files passed, so their agents merge.
const agentsOf = ({ files }: ServeSetup): Readonly<Record<string, Agent>> => ({
  ...mergedModels(files.models, files.brewery.defaults?.models, []),
});

const agentChanges = (from: ServeSetup, to: ServeSetup): string[] => {
  const [before, after] = [agentsOf(from), agentsOf(to)];
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((name) => {
    const was = before[name];
    const is = after[name];
    if (was === undefined) return [`models.jsonc: ${name} added`];
    if (is === undefined) return [`models.jsonc: ${name} removed`];
    const { settings: hid, tasted: had, ...open } = was;
    const { settings: hides, tasted: has, ...now } = is;
    return [
      ...differences(open, now, name).map((each) => `models.jsonc: ${changed(each)}`),
      // Only the names: never a value of these.
      ...differences(hid ?? {}, hides ?? {}).map(
        ({ path }) => `models.jsonc: ${name} ${path.split('.')[0]} changed`,
      ),
      ...(isDeepStrictEqual(had, has) ? [] : [`models.jsonc: ${name} tasted changed`]),
    ];
  });
};

/** The file at `path` by what it is: `recipe stout`, `test map of acme/web`. */
const named = (path: string): string => {
  const [folder, ...rest] = path.split('/');
  return `${BREWERY_FOLDERS[String(folder)]} ${rest.join('/').replace(/\.(jsonc|md)$/, '')}`;
};

/** The Brewery's own files a setup was made from, by their path. */
const filesOf = ({ files }: ServeSetup) => {
  const { recipes, brewers, lenses = [] } = files.brewery;
  const all = [
    ...recipes,
    ...brewers,
    ...lenses,
    ...(files.houseYeast ?? []),
    ...(files.testMaps ?? []),
  ];
  return new Map(all.map((file) => [file.path, file]));
};

const fileChanges = (from: ServeSetup, to: ServeSetup): string[] => {
  const [before, after] = [filesOf(from), filesOf(to)];
  return [...new Set([...before.keys(), ...after.keys()])].flatMap((path) => {
    const was = before.get(path);
    const is = after.get(path);
    if (isDeepStrictEqual(was, is)) return [];
    if (was === undefined) return [`${named(path)} added`];
    if (is === undefined) return [`${named(path)} removed`];
    // Nothing is known of an unread file, so it is not said to have changed.
    if ('unreadable' in is) return [`${named(path)} cannot be read: ${is.unreadable}`];
    return [`${named(path)} changed`];
  });
};

/**
 * One line for each change from the files of `last` to those of `next`; `started` is what serve
 * began with, whose repositories and other start-bound settings it goes on with.
 */
export const settingsChanges = (
  started: ServeSetup,
  last: ServeSetup,
  next: ServeSetup,
): string[] => {
  const before = configOf(last).repositories;
  const after = configOf(next).repositories;
  // A repository added or removed needs a restart, which is said once below.
  const repos = started.repositories
    .map(({ repo }) => repo)
    .filter((repo) => repo in before && repo in after);
  const said = differences(boundAtStart(started), boundAtStart(last));
  return [
    // Never the command: who knows the address in it may read or send its messages.
    ...(last.notify?.command === next.notify?.command ? [] : ['notify changed']),
    ...differences(takenOver(last, repos), takenOver(next, repos)).map(changed),
    ...agentChanges(last, next),
    ...fileChanges(last, next),
    // Against what serve goes on with, so a setting put back is not asked a restart for.
    ...differences(boundAtStart(started), boundAtStart(next))
      .filter((each) => !said.some((before) => isDeepStrictEqual(before, each)))
      .map((each) => `${changed(each)} needs a restart`),
  ];
};
