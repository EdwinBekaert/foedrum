// The answers of the code host's jobs and check-run annotations endpoints for a CI run, in the shape
// the host gives them, and the plain job the ci-ok decision reads from them.

import type { RunJob } from '../../scripts/ci-ok/core.ts';

/** A job a runner took and that ended as `conclusion`, as the jobs endpoint lists it. */
export const apiJobRan = (id: number, name: string, conclusion: string | null) => ({
  id,
  name,
  conclusion,
  status: conclusion === null ? 'in_progress' : 'completed',
  runner_id: 7,
  runner_name: 'GitHub Actions 7',
  steps: [{ name: 'Set up job', status: 'completed', conclusion: 'success', number: 1 }],
});

/** A job that was cancelled with no runner: the host records runner 0, an empty runner name, no steps. */
export const apiJobNoRunner = (id: number, name: string) => ({
  id,
  name,
  conclusion: 'cancelled',
  status: 'completed',
  runner_id: 0,
  runner_name: '',
  steps: [],
});

/** The jobs endpoint's answer for a run. */
export const jobsAnswer = (...jobs: object[]) => ({ total_count: jobs.length, jobs });

/** The job as `parseJobs` keeps it. */
export const runJob = (id: number, name: string, conclusion: string | null): RunJob => ({
  id,
  name,
  conclusion,
});

const annotation = (message: string) => ({
  path: '.github',
  start_line: 1,
  end_line: 1,
  start_column: null,
  end_column: null,
  annotation_level: 'failure',
  title: '',
  message,
  raw_details: '',
  blob_href: 'https://github.example.test/owner/repo/blob/0000/.github',
});

export const NOT_ACQUIRED_MESSAGE =
  'The job was not acquired by Runner of type hosted even after multiple attempts';

/** The check-run annotations of a job that no runner took. */
export const notAcquiredAnnotations = () => [
  annotation('Internal server error. Correlation ID: 00000000-0000-0000-0000-000000000000'),
  annotation(NOT_ACQUIRED_MESSAGE),
];

/** The annotations of a job somebody cancelled while it waited for a runner. */
export const canceledByHandAnnotations = () => [annotation('The operation was canceled.')];

/** The annotations of a job a runner took and that ran into its timeout. */
export const timedOutAnnotations = () => [
  annotation(
    'The job running on runner GitHub Actions 7 has exceeded the maximum execution time of 20 minutes.',
  ),
];
