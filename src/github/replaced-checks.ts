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
 * `runs` without those a newer run of the same workflow for the same event replaced. The runs of
 * two events both stand, as a push's and a pull request's do. A newer run counts once a check of it
 * is listed. It replaces the checks whose job it ran, by name, and all of them when it skipped no
 * job: a skipped job judged nothing, and the names of two runs can differ, since a matrix job that
 * was skipped or cancelled early has no matrix in its name.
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
  const replaces = (newer: WorkflowRun, name: string): boolean => {
    const checks = listed.get(newer.check_suite_id) ?? [];
    const ran = checks.filter(({ conclusion }) => conclusion !== 'skipped');
    return (
      checks.length > 0 && (ran.length === checks.length || ran.some((run) => run.name === name))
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
          replaces(other, run.name),
      )
    );
  });
};
