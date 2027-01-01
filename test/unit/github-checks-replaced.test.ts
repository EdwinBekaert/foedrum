// The check runs of a workflow run that a newer run of the same workflow replaced on one commit:
// GitHub lists both runs' and the reader keeps the ones that stand. From synthetic answers in the
// shape GitHub's REST API gives, through a fake `fetch`; no network.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { githubCheckReader } from '../../src/github/checks.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import { type Answer, fakeFetch } from '../helpers/fake-fetch.ts';
import { ghOver } from '../helpers/fake-gh.ts';

const api = 'https://api.github.com';
const pullRequest = 'https://github.com/acme/web/pull/12';
const head = 'a'.repeat(40);
const workflowRunsUrl = `${api}/repos/acme/web/actions/runs?head_sha=${head}&per_page=10`;

/** A workflow run: the suite its check runs are in, and its place among the workflow's runs. */
interface WorkflowRun {
  suite: number;
  number: number;
  workflow?: number;
  event?: string;
  /** The pull requests GitHub names for the run. */
  pulls?: number[];
}
type Listed = [suite: number, name: string, conclusion: string | null, slug?: string];

const page = (field: string, items: unknown[]): Answer => ({
  status: 200,
  body: { total_count: items.length, [field]: items },
});

/** What the reader makes of the listed check runs, as `suite name conclusion`, and what it asked. */
const readOf = async (listed: Listed[], workflowRuns?: WorkflowRun[] | Answer) => {
  const answers = [
    page(
      'check_runs',
      listed.map(([suite, name, conclusion, slug = 'github-actions'], at) => ({
        id: at + 1,
        name,
        status: conclusion === null ? 'in_progress' : 'completed',
        conclusion,
        html_url: `https://github.com/acme/web/actions/runs/${suite}/job/${at + 1}`,
        app: { slug },
        check_suite: { id: suite },
      })),
    ),
    page('statuses', []),
    ...(workflowRuns === undefined
      ? []
      : [
          Array.isArray(workflowRuns)
            ? page(
                'workflow_runs',
                workflowRuns.map(
                  ({ suite, number, workflow = 5, event = 'pull_request', pulls = [12] }) => ({
                    id: suite,
                    check_suite_id: suite,
                    workflow_id: workflow,
                    event,
                    run_number: number,
                    run_attempt: 1,
                    pull_requests: pulls.map((pull) => ({ number: pull })),
                  }),
                ),
              )
            : workflowRuns,
        ]),
  ];
  const fake = fakeFetch(answers);
  const client = createGitHubClient({ exec: ghOver(fake.fetch).exec });
  const reader = githubCheckReader(createGitHubReads(client), client);
  const checks = await reader.checks(pullRequest, head);
  return {
    checks: checks.map(({ name, conclusion = 'running', url = '' }) =>
      [/runs\/(\d+)/.exec(url)?.[1], name, conclusion].join(' '),
    ),
    asked: fake.requests.map(({ url }) => url),
  };
};

describe('githubCheckReader: a workflow that ran more than once on the head (#2411)', () => {
  it('leaves out the checks of a cancelled run that a newer run replaced', async () => {
    // The newer run has the lower suite id and is listed last: only its number tells it is newer.
    const { checks, asked } = await readOf(
      [
        [30, 'ci-ok', 'failure'],
        [30, 'check', 'cancelled'],
        // GitHub names a job so when it is cancelled before its matrix is made.
        [30, 'package', 'cancelled'],
        [20, 'ci-ok', 'success'],
        [20, 'check', 'success'],
        [20, 'package (linux)', 'success'],
      ],
      [
        { suite: 30, number: 8 },
        { suite: 20, number: 9 },
      ],
    );
    assert.deepEqual(checks, [
      '20 ci-ok success',
      '20 check success',
      '20 package (linux) success',
    ]);
    assert.equal(asked.at(-1), workflowRunsUrl);
  });

  it('reads the newer run as it stands, failed or still running', async () => {
    const { checks } = await readOf(
      [
        [10, 'title', 'failure'],
        [11, 'title', 'failure'],
        [12, 'title', null],
      ],
      [
        { suite: 12, number: 3 },
        { suite: 10, number: 1 },
        { suite: 11, number: 2 },
      ],
    );
    assert.deepEqual(checks, ['12 title running']);
    const failed = await readOf(
      [
        [10, 'title', 'success'],
        [11, 'title', 'failure'],
      ],
      [
        { suite: 10, number: 1 },
        { suite: 11, number: 2 },
      ],
    );
    assert.deepEqual(failed.checks, ['11 title failure']);
  });

  it('leaves out an older check a run between ran again, though the newest run skipped it', async () => {
    const { checks } = await readOf(
      [
        [10, 'test', 'failure'],
        [11, 'test', 'success'],
        [12, 'test', 'skipped'],
      ],
      [
        { suite: 10, number: 1 },
        { suite: 11, number: 2 },
        { suite: 12, number: 3 },
      ],
    );
    assert.deepEqual(checks, ['11 test success', '12 test skipped']);
  });

  it('leaves out a cancelled job a newer run ran under its full names, though it skipped another', async () => {
    const { checks } = await readOf(
      [
        [10, 'package', 'cancelled'],
        [10, 'check', 'cancelled'],
        [11, 'package / package (ubuntu-latest)', 'success'],
        [11, 'check (linux)', 'failure'],
        [11, 'keep the package', 'skipped'],
      ],
      [
        { suite: 10, number: 1 },
        { suite: 11, number: 2 },
      ],
    );
    assert.deepEqual(checks, [
      '11 package / package (ubuntu-latest) success',
      '11 check (linux) failure',
      '11 keep the package skipped',
    ]);
  });

  it("leaves out a push's replaced check, whatever pull requests its runs name", async () => {
    const { checks } = await readOf(
      [
        [10, 'build', 'failure'],
        [11, 'build', 'success'],
      ],
      [
        { suite: 10, number: 1, event: 'push', pulls: [] },
        { suite: 11, number: 2, event: 'push', pulls: [12, 13] },
      ],
    );
    assert.deepEqual(checks, ['11 build success']);
  });
});

describe('githubCheckReader: checks no newer run replaced (regression tests, #2411)', () => {
  it('keeps the failure of another workflow whose job has the same name', async () => {
    const { checks } = await readOf(
      [
        [10, 'build', 'failure'],
        [11, 'build', 'success'],
      ],
      [
        { suite: 10, number: 1, workflow: 5 },
        { suite: 11, number: 2, workflow: 6 },
      ],
    );
    assert.deepEqual(checks, ['10 build failure', '11 build success']);
  });

  it('keeps the failure of a run of the same workflow for another event', async () => {
    const { checks } = await readOf(
      [
        [10, 'build', 'failure'],
        [11, 'build', 'success'],
      ],
      [
        { suite: 10, number: 1, event: 'push' },
        { suite: 11, number: 2, event: 'pull_request' },
      ],
    );
    assert.deepEqual(checks, ['10 build failure', '11 build success']);
  });

  it('keeps the failure of a run not known to be of the same pull request', async () => {
    // Two open pull requests can share a head commit, and GitHub names none for a fork's run.
    const cases: [older: number[], newer: number[]][] = [
      [[12], [13]],
      [
        [12, 13],
        [12, 13],
      ],
      [[12], [12, 13]],
      [[12], []],
      [[], []],
    ];
    for (const [older, newer] of cases) {
      const { checks } = await readOf(
        [
          [10, 'build', 'failure'],
          [11, 'build', 'success'],
        ],
        [
          { suite: 10, number: 1, pulls: older },
          { suite: 11, number: 2, pulls: newer },
        ],
      );
      assert.deepEqual(checks, ['10 build failure', '11 build success']);
    }
  });

  it('keeps a check no job of the newer run clearly corresponds to', async () => {
    const cases: [old: string, conclusion: string, newer: [string, string][]][] = [
      // A failure is no job cancelled before its names were made.
      ['test', 'failure', [['test (linux)', 'success']]],
      ['test', 'cancelled', [['test-docs (linux)', 'success']]],
      // The newer run skipped one of its jobs, or has a job of the bare name too.
      [
        'test',
        'cancelled',
        [
          ['test (linux)', 'success'],
          ['test (mac)', 'skipped'],
        ],
      ],
      [
        'test',
        'cancelled',
        [
          ['test (linux)', 'success'],
          ['test', 'skipped'],
        ],
      ],
    ];
    for (const [old, conclusion, newer] of cases) {
      const { checks } = await readOf(
        [
          [10, old, conclusion],
          ...newer.map(([name, ended]): Listed => [11, name, ended]),
          [11, 'deploy', 'skipped'],
        ],
        [
          { suite: 10, number: 1 },
          { suite: 11, number: 2 },
        ],
      );
      assert.equal(checks[0], `10 ${old} ${conclusion}`);
    }
  });

  it('keeps the failure of a job the newer run skipped', async () => {
    // A matrix job that is skipped has the name it has before its matrix is made.
    const { checks } = await readOf(
      [
        [10, 'test (linux)', 'failure'],
        [11, 'test', 'skipped'],
      ],
      [
        { suite: 10, number: 1 },
        { suite: 11, number: 2 },
      ],
    );
    assert.deepEqual(checks, ['10 test (linux) failure', '11 test skipped']);
  });

  it('keeps every check while the newer run has none listed yet', async () => {
    const { checks } = await readOf(
      [
        [10, 'build', 'failure'],
        [13, 'lint', 'success'],
      ],
      [
        { suite: 10, number: 1 },
        { suite: 13, number: 1, workflow: 6 },
        { suite: 12, number: 2 },
      ],
    );
    assert.deepEqual(checks, ['10 build failure', '13 lint success']);
  });

  it("keeps another app's check, and one whose workflow run is not listed", async () => {
    const { checks } = await readOf(
      [
        [9, 'review', 'failure', 'some-app'],
        [10, 'build', 'failure'],
        [11, 'build', 'success'],
      ],
      [{ suite: 11, number: 2 }],
    );
    assert.deepEqual(checks, ['9 review failure', '10 build failure', '11 build success']);
  });

  it('asks for no workflow run when one run has checks, or none is failed or running', async () => {
    const one = await readOf([
      [10, 'build', 'failure'],
      [10, 'lint', null],
      [9, 'review', 'failure', 'some-app'],
    ]);
    assert.deepEqual(one.checks, ['10 build failure', '10 lint running', '9 review failure']);
    const green = await readOf([
      [10, 'build', 'success'],
      [11, 'build', 'neutral'],
      [11, 'deploy', 'skipped'],
    ]);
    assert.deepEqual(green.checks, ['10 build success', '11 build neutral', '11 deploy skipped']);
  });
});
