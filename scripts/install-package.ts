// `npm run install:package -- [<commit>]`: installs the CI package of a commit of main globally,
// the newest that passed with no commit named. install-package/core.ts decides and runs gh, tar
// and npm; this only wires it.

import { join } from 'node:path';
import { stopOnSignals } from '../src/platform/processes.ts';
import { installPackage } from './install-package/core.ts';
import { spawnProcess } from './process-runner.ts';

if (import.meta.main) {
  // Outside Windows gh and npm lead process groups of their own, which a Ctrl+C does not reach.
  const signal = stopOnSignals();
  process.exitCode = await installPackage(process.argv.slice(2), {
    run: (file, args, cwd) => spawnProcess(file, args, cwd, { signal }),
    out: (line) => console.log(line),
    root: join(import.meta.dirname, '..'),
  });
}
