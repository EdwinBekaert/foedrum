// The last job of CI, `ci-ok`, the one required check. ci-ok/core.ts decides; this shell reads the
// needed jobs' results and the event from the environment the job sets, and the run's job list
// only when a result is not success.

import { type CiOkVerdict, ciOk, parseJobs } from './ci-ok/core.ts';

// The jobs endpoint's answer for the run, as parsed JSON.
export type ReadJobs = () => Promise<unknown>;

const NAMES = ['CHECK', 'PACKAGE', 'AUDIT', 'CLA', 'EVENT'] as const;

export const runCiOk = async (env: NodeJS.ProcessEnv, readJobs: ReadJobs): Promise<CiOkVerdict> => {
  const missing = NAMES.filter((name) => env[name] === undefined || env[name] === '');
  if (missing.length > 0) {
    return { ok: false, line: `${missing.join(', ')} must be set by the CI job` };
  }
  const results = {
    check: env.CHECK as string,
    package: env.PACKAGE as string,
    audit: env.AUDIT as string,
    cla: env.CLA as string,
  };
  const event = env.EVENT as string;
  if (results.check === 'success' && results.package === 'success') {
    return ciOk(event, results, []);
  }
  try {
    return ciOk(event, results, parseJobs(await readJobs()));
  } catch (error) {
    return { ok: false, line: `the run's job list could not be read: ${String(error)}` };
  }
};

if (import.meta.main) {
  const readJobs: ReadJobs = async () => {
    const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID, GH_TOKEN } = process.env;
    const response = await fetch(
      `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}/jobs?per_page=100`,
      { headers: { Authorization: `Bearer ${GH_TOKEN}`, Accept: 'application/vnd.github+json' } },
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  };
  const verdict = await runCiOk(process.env, readJobs);
  console.log(verdict.line);
  process.exitCode = verdict.ok ? 0 : 1;
}
