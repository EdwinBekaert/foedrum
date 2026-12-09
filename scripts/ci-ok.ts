// The last job of CI, `ci-ok`, the one required check. ci-ok/core.ts decides; this shell reads the
// needed jobs' results and the event from the environment the job sets, and the run's job list
// only when a result is not success.

import { type CiOkVerdict, ciOk, parseJobs } from './ci-ok/core.ts';

// The jobs endpoint's answer for the run, as parsed JSON.
type ReadJobs = () => Promise<unknown>;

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

export type Fetch = (
  url: string,
  init: { headers: Record<string, string> },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

// The run's jobs from GitHub's API, with the job's own token.
export const fetchJobs =
  (env: NodeJS.ProcessEnv, fetchFn: Fetch): ReadJobs =>
  async () => {
    const run = `${env.GITHUB_API_URL}/repos/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`;
    const response = await fetchFn(`${run}/jobs?per_page=100`, {
      headers: { Authorization: `Bearer ${env.GH_TOKEN}`, Accept: 'application/vnd.github+json' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  };

// The exit code of the command, or undefined when the file is imported and not the script run.
export const exitCodeWhenMain = async (
  isMain: boolean,
  env: NodeJS.ProcessEnv,
  fetchFn: Fetch,
  out: (line: string) => void,
): Promise<number | undefined> => {
  if (!isMain) return undefined;
  const verdict = await runCiOk(env, fetchJobs(env, fetchFn));
  out(verdict.line);
  return verdict.ok ? 0 : 1;
};

process.exitCode = await exitCodeWhenMain(import.meta.main, process.env, fetch, console.log);
