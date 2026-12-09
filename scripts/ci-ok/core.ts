// Decides whether the run is green for `ci-ok`, from the results of the jobs it needs and the
// run's job list: a macOS job that was cancelled because no runner was acquired does not block.

// One job of the run, as the jobs endpoint of the code host lists it.
export interface RunJob {
  id: number;
  name: string;
  conclusion: string | null;
}

// The `result` of each job `ci-ok` needs.
export interface NeedResults {
  check: string;
  package: string;
  audit: string;
  cla: string;
}

export interface CiOkVerdict {
  ok: boolean;
  line: string;
}

// The jobs of the endpoint's answer, `{ jobs: [...] }`, and only the fields the decision reads.
export const parseJobs = (body: unknown): RunJob[] => {
  if (typeof body !== 'object' || body === null || !('jobs' in body) || !Array.isArray(body.jobs)) {
    throw new Error('the answer has no jobs list');
  }
  throw new Error('not implemented');
};

// Whether the check-run annotations of a job say that no runner was acquired for it.
export const isNotAcquired = (_annotations: unknown): boolean => {
  throw new Error('not implemented');
};

// The names of a needed job's legs: a matrix names each `<job> (<os>)`, and a reusable workflow's
// job is prefixed with the calling job's id.
const LEG_PREFIX = { check: 'check (', package: 'package / package (' } as const;

// Only a macOS leg that no runner took is let through: a leg that ran and was then cancelled (a
// timeout) and a Linux or Windows leg that got no runner still fail the run.
const isLostMacos = (job: RunJob, _notAcquired: ReadonlySet<number>): boolean => {
  if (!/\(macos[^)]*\)$/.test(job.name) || job.conclusion !== 'cancelled') return false;
  throw new Error('not implemented');
};

// `notAcquired` holds the ids of the jobs whose annotations say that no runner was acquired.
export const ciOk = (
  event: string,
  results: NeedResults,
  jobs: readonly RunJob[],
  notAcquired: ReadonlySet<number>,
): CiOkVerdict => {
  const lines = [
    `check: ${results.check}`,
    `package: ${results.package}`,
    `audit: ${results.audit}`,
    `cla: ${results.cla}`,
  ];
  let ok = true;
  // The CLA job runs only on a pull request; on a push or the nightly run it is skipped.
  if (results.cla !== 'success' && !(event !== 'pull_request' && results.cla === 'skipped')) {
    ok = false;
  }
  if (results.audit !== 'success') ok = false;
  for (const need of ['check', 'package'] as const) {
    if (results[need] === 'success') continue;
    const unsuccessful = jobs.filter(
      (job) => job.name.startsWith(LEG_PREFIX[need]) && job.conclusion !== 'success',
    );
    if (unsuccessful.length === 0) {
      ok = false;
      lines.push(`${need}: ${results[need]}, and no job of the run explains it`);
    }
    for (const job of unsuccessful) {
      if (isLostMacos(job, notAcquired)) {
        lines.push(`${job.name}: no runner was acquired, not blocking`);
      } else {
        ok = false;
        lines.push(`${job.name}: ${job.conclusion}`);
      }
    }
  }
  return { ok, line: lines.join('\n') };
};
