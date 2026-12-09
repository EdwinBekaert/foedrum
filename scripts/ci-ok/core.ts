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
  return body.jobs.map(({ id, name, conclusion }) => ({ id, name, conclusion }));
};

// The sentence the host writes as an annotation of a job it could not give a runner. A job that a
// runner took can quote it in a step's output, so only a message that starts with it counts.
const NOT_ACQUIRED = 'The job was not acquired by Runner';

// Whether the check-run annotations of a job say that no runner was acquired for it.
export const isNotAcquired = (annotations: unknown): boolean => {
  if (!Array.isArray(annotations)) throw new Error('the answer has no annotations list');
  return annotations.some(
    (entry) =>
      typeof entry === 'object' &&
      entry !== null &&
      typeof entry.message === 'string' &&
      entry.message.startsWith(NOT_ACQUIRED),
  );
};

// The names of a needed job's legs: a matrix names each `<job> (<os>)`, and a reusable workflow's
// job is prefixed with the calling job's id.
const LEG_PREFIX = { check: 'check (', package: 'package / package (' } as const;

// A macOS leg that was cancelled: the only kind whose annotations can show that no runner took it.
export const isCancelledMacos = (job: RunJob): boolean =>
  /\(macos[^)]*\)$/.test(job.name) && job.conclusion === 'cancelled';

// Only a macOS leg that no runner took is let through: a leg that ran and was then cancelled (a
// timeout) and a Linux or Windows leg that got no runner still fail the run.
const isLostMacos = (job: RunJob, notAcquired: ReadonlySet<number>): boolean =>
  isCancelledMacos(job) && notAcquired.has(job.id);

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
        lines.push(`::warning::${job.name}: no runner was acquired, not blocking`);
      } else {
        ok = false;
        lines.push(`${job.name}: ${job.conclusion}`);
      }
    }
  }
  return { ok, line: lines.join('\n') };
};
