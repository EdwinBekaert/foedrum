// Decides whether the run is green for `ci-ok`, from the results of the jobs it needs and the
// run's job list: a macOS job that was cancelled because no runner was acquired does not block.

// One job of the run, as the jobs endpoint of the code host lists it: `runner_id` is null for a job
// that no runner took.
export interface RunJob {
  name: string;
  conclusion: string | null;
  runner_id: number | null;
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
export const parseJobs = (_body: unknown): RunJob[] => {
  throw new Error('not implemented');
};

export const ciOk = (
  _event: string,
  _results: NeedResults,
  _jobs: readonly RunJob[],
): CiOkVerdict => {
  throw new Error('not implemented');
};
