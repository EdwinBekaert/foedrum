// Finds the CI package of a commit of main whose ci-ok passed, checks the commit it names, and
// installs it globally with npm; gh, tar and npm run through the injected runner.

import type { RunProcess } from '../process-runner.ts';

export interface InstallOptions {
  run: RunProcess;
  out: (line: string) => void;
  /** The checkout the script runs from; its downloads go under `.foedrum/tmp/`. */
  root: string;
}

/** Installs what `args` (the command line after the script) asks for; the exit code. */
export const installPackage = async (
  _args: readonly string[],
  _options: InstallOptions,
): Promise<number> => {
  throw new Error('not implemented');
};
