// Part of `npm run check`: fails when two files in docs/adr/ have the same four-digit number,
// naming both. Only the names are read; the index's other checks run at a milestone's end.
// It reads docs/adr/ of the working folder, where `npm run check` runs it.

import { readdirSync } from 'node:fs';
import { numberClashes } from './adr-index/core.ts';

export interface RunDeps {
  /** The names of the files in docs/adr/. */
  list: () => string[];
  out: (text: string) => void;
}

const FOLDER = 'docs/adr/';

// The command without the process: 1 when two records share a number, else 0.
export const run = ({ list, out }: RunDeps): number => {
  const clashes = numberClashes(list());
  for (const clash of clashes) out(`${FOLDER}${clash}\n`);
  return clashes.length > 0 ? 1 : 0;
};

// No `if` here: a block is a branch of the coverage report, and the process test that runs it is not
// in the report of the unit tests that import this file, so its branch would stay not taken (ADR 0274).
[import.meta.main].filter(Boolean).forEach(() => {
  process.exitCode = run({
    list: () => readdirSync(FOLDER),
    out: (text) => process.stdout.write(text),
  });
});
