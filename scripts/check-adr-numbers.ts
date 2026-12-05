// Part of `npm run check`: fails when two files in docs/adr/ have one id (`0526`, `1452b`),
// naming both (ADR 1455). Only the names are read; the index's other checks run at a milestone's end.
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

if (import.meta.main) {
  process.exitCode = run({
    list: () => readdirSync(FOLDER),
    out: (text) => process.stdout.write(text),
  });
}
