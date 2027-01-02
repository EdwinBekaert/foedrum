// The places of the helpers that run at once. Each helper is a process of its own, so a place is
// held with `takeFileLock` on its file in the work root, which the operating system releases when
// that process dies.

import { join } from 'node:path';

/** The folder of the helpers in the work root: a lock and a folder for each place. */
export const helpersFolder = (workRoot: string): string => join(workRoot, 'helpers');

/** The lock file of place `place` in the work root, counted from 0 up to the limit of helpers. */
export const helperPlacePath = (workRoot: string, place: number): string =>
  join(helpersFolder(workRoot), `${place}.lock`);
