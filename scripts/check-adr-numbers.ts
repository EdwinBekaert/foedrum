// Part of `npm run check`: fails when two files in docs/adr/ have the same four-digit number,
// naming both. Only the names are read; the index's other checks run at a milestone's end.

import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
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

if (import.meta.main) {
  const folder = fileURLToPath(new URL('../docs/adr/', import.meta.url));
  process.exitCode = run({
    list: () => readdirSync(folder),
    out: (text) => process.stdout.write(text),
  });
}
