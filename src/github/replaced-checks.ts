// Which check runs of a commit still stand (docs/design/intake/open-pull-requests.md). A workflow
// that ran twice on one commit has two check suites, and GitHub lists the check runs of both. Pure.

import type { GitHubCheckRun, GitHubWorkflowRun } from '../schemas/github.ts';
import type { z } from '../schemas/zod.ts';

type CheckRun = z.infer<typeof GitHubCheckRun>;
type WorkflowRun = z.infer<typeof GitHubWorkflowRun>;

/** The suite of a check run of GitHub Actions, the only app whose suites are workflow runs. */
const suiteOf = ({ app, check_suite }: CheckRun): number | undefined =>
  app?.slug === 'github-actions' ? check_suite?.id : undefined;

/** Whether `runs` hold the checks of more than one workflow run. */
export const ofSeveralRuns = (runs: readonly CheckRun[]): boolean =>
  new Set(runs.map(suiteOf).filter((suite) => suite !== undefined)).size > 1;

/**
 * Whether two runs of one event judge the same tree. Two pull requests can have one head commit and
 * different bases, so their runs do only when each names the same single pull request.
 */
const sameTree = (one: WorkflowRun, other: WorkflowRun): boolean => {
  if (!one.event.startsWith('pull_request')) return true;
  const [mine, ...more] = one.pull_requests ?? [];
  const [theirs, ...others] = other.pull_requests ?? [];
  return (
    mine !== undefined && mine.number === theirs?.number && more.length === 0 && others.length === 0
  );
};

/**
 * Whether `checks` of a newer run hold the jobs the cancelled `old` check would have become: a job
 * cancelled before its matrix or called workflow is made has its bare name, `package` for
 * `package (linux)` or `package / build`. Not when one was skipped, or a job has the bare name still.
 */
const ranExpanded = (old: CheckRun, checks: readonly CheckRun[]): boolean => {
  if (old.conclusion !== 'cancelled' || checks.some(({ name }) => name === old.name)) return false;
  const made = checks.filter(
    ({ name }) => name.startsWith(`${old.name} (`) || name.startsWith(`${old.name} / `),
  );
  return made.length > 0 && made.every(({ conclusion }) => conclusion !== 'skipped');
};

/**
 * `runs` without those a newer run of the same workflow for the same event and pull request
 * replaced. The runs of two events both stand, as a push's and a pull request's do. A newer run
 * counts once a check of it is listed. It replaces the checks whose job it ran, by name, and all
 * of them when it skipped no job: a skipped job judged nothing, and the names of two runs can differ, since a matrix job that
 * was skipped or cancelled early has no matrix in its name (`ranExpanded`).
 */
export const withoutReplaced = (
  runs: readonly CheckRun[],
  workflowRuns: readonly WorkflowRun[],
): CheckRun[] => {
  const bySuite = new Map(workflowRuns.map((run) => [run.check_suite_id, run]));
  const listed = Map.groupBy(
    runs.filter((run) => suiteOf(run) !== undefined),
    suiteOf,
  );
  const replaces = (newer: WorkflowRun, old: CheckRun): boolean => {
    const checks = listed.get(newer.check_suite_id) ?? [];
    const ran = checks.filter(({ conclusion }) => conclusion !== 'skipped');
    return (
      checks.length > 0 &&
      (ran.length === checks.length ||
        ran.some(({ name }) => name === old.name) ||
        ranExpanded(old, checks))
    );
  };
  return runs.filter((run) => {
    const suite = suiteOf(run);
    const own = suite === undefined ? undefined : bySuite.get(suite);
    return (
      own === undefined ||
      !workflowRuns.some(
        (other) =>
          other.workflow_id === own.workflow_id &&
          other.event === own.event &&
          other.run_number > own.run_number &&
          sameTree(own, other) &&
          replaces(other, run),
      )
    );
  });
};
