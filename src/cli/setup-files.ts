// The files of a Brewery's checkout that `foedrum serve` is set up from: their text, and the
// operating system's reports of a change to one.

import { type FSWatcher, readdirSync, readFileSync, watch } from 'node:fs';
import { join } from 'node:path';
import { readBreweryFiles, readHouseYeast, readTestMaps } from '../engine/brewery-files.ts';
import { errorCode } from '../platform/errors.ts';
import type { ServeInputs } from './serve-config.ts';

export const readIfThere = (path: string): string | undefined => {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined;
    throw error;
  }
};

/** The text of the Brewery's files in the checkout `cwd`, as serve's setup reads them. */
export const setupFilesIn = (cwd: string): ServeInputs['files'] => ({
  config: readIfThere(join(cwd, 'foedrum.jsonc')),
  local: readIfThere(join(cwd, '.foedrum', 'local.jsonc')),
  models: readIfThere(join(cwd, 'models.jsonc')),
  brewery: readBreweryFiles(cwd),
  houseYeast: readHouseYeast(cwd),
  testMaps: readTestMaps(cwd),
});

/** The Brewery's folders of those files, each with what a file in it is. */
export const BREWERY_FOLDERS: Readonly<Record<string, string>> = {
  recipes: 'recipe',
  brewers: 'brewer',
  lenses: 'lens',
  'house-yeast': 'house rule',
  'test-maps': 'test map of',
};

/** The folders that hold those files, each with the names that count in it: every name without. */
const foldersIn = (root: string): { folder: string; names?: readonly string[] }[] => {
  const below = (folder: string): string[] => {
    try {
      return readdirSync(join(root, folder), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => `${folder}/${entry.name}`);
    } catch {
      return [];
    }
  };
  const kinds = Object.keys(BREWERY_FOLDERS);
  const owners = below('house-yeast');
  return [
    { folder: '.', names: ['foedrum.jsonc', 'models.jsonc', '.foedrum', ...kinds] },
    // The event store is written in this folder all the time.
    { folder: '.foedrum', names: ['local.jsonc'] },
    ...[
      ...kinds,
      'lenses/diff',
      'lenses/plan',
      ...owners,
      ...owners.flatMap(below),
      ...below('test-maps'),
    ].map((folder) => ({ folder })),
  ];
};

/**
 * Calls `changed` at each change the operating system reports of a file `setupFilesIn` reads in
 * `root`, until the returned function stops it. It watches folders, so a file saved by renaming
 * another over it goes on being reported. What it cannot watch it says nothing of: serve also reads
 * the files now and then.
 */
export const watchSetupFiles = (root: string, changed: () => void): (() => void) => {
  let watchers: FSWatcher[] = [];
  const close = (): void => {
    for (const watcher of watchers) watcher.close();
    watchers = [];
  };
  const open = (): void => {
    for (const { folder, names } of foldersIn(root)) {
      try {
        const watcher = watch(join(root, folder), { persistent: false }, (_event, name) => {
          if (names !== undefined && name !== null && !names.includes(name)) return;
          // Watches the folders as they are now; the read this report leads to comes later, so it
          // sees what changed in between.
          close();
          open();
          changed();
        });
        // A folder removed under its watch must not end serve.
        watcher.on('error', () => {});
        watchers.push(watcher);
      } catch {
        // No such folder, or no watch to be had.
      }
    }
  };
  open();
  return close;
};
