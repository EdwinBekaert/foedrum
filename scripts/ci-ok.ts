// The last job of CI, `ci-ok`, the one required check. ci-ok/core.ts decides; this shell reads the
// needed jobs' results and the event from the environment the job sets, and the run's job list
// only when a result is not success.

import type { CiOkVerdict } from './ci-ok/core.ts';

// The jobs endpoint's answer for the run, as parsed JSON.
export type ReadJobs = () => Promise<unknown>;

export const runCiOk = (_env: NodeJS.ProcessEnv, _readJobs: ReadJobs): Promise<CiOkVerdict> => {
  throw new Error('not implemented');
};
