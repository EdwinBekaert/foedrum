// An installed package in a scratch folder, as far as Foedrum's reader of its commit sees one: the
// commit file its build wrote, beside the folder its emitted modules lie in.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Writes a package of `commit` into `folder`; the URL of its emitted reader of that commit. */
export const installedPackage = (folder: string, commit: string): string => {
  const modules = join(folder, 'dist', 'cli');
  mkdirSync(modules, { recursive: true });
  writeFileSync(join(folder, 'dist', 'commit.json'), JSON.stringify({ commit }));
  return pathToFileURL(join(modules, 'package-behind.js')).href;
};
