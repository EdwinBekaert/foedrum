// `foedrum serve` hands the step a repository names as its CI test step (`checks.ciTestStep`) to the
// intake, which reads the steps of a failed job with it (#1758): through runServe, over a fake GitHub
// whose job failed in a step before the tests. A repository that names none reads no steps.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { fakeGitHubApi, type Instead } from '../helpers/fake-github-api.ts';
import { FAKE_COMMIT } from '../helpers/fake-worktrees.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';

describe('runServe: the CI test step of a repository (#1758)', () => {
  const f = serveFixture();

  const served = async (ciTestStep: string | undefined) => {
    f.setup = {
      ...f.setup,
      intake: { ...f.setup.intake, pollEveryMs: 0 },
      repositories: f.setup.repositories.map((repository) =>
        ciTestStep === undefined ? repository : { ...repository, ciTestStep },
      ),
    };
    const asked: string[] = [];
    const instead = (_method: string, url: URL): Instead | undefined => {
      asked.push(url.pathname);
      if (/^\/repos\/acme\/web\/pulls\/\d+$/.test(url.pathname)) {
        return { status: 200, body: { state: 'open', head: { sha: FAKE_COMMIT } } };
      }
      if (url.pathname.endsWith(`/commits/${FAKE_COMMIT}/check-runs`)) {
        const run = {
          id: 9,
          app: { slug: 'github-actions' },
          name: 'ci / test',
          status: 'completed',
          conclusion: 'failure',
          html_url: 'https://github.com/acme/web/actions/runs/1/job/9',
        };
        return { status: 200, body: { total_count: 1, check_runs: [run] } };
      }
      if (url.pathname.endsWith(`/commits/${FAKE_COMMIT}/status`)) {
        return { status: 200, body: { statuses: [] } };
      }
      if (url.pathname.endsWith('/actions/jobs/9/logs')) return { status: 404 };
      if (url.pathname.endsWith('/actions/jobs/9')) {
        const steps = [
          { name: 'Disable 8dot3 names', conclusion: 'failure' },
          { name: 'Test', conclusion: 'skipped' },
        ];
        return { status: 200, body: { steps } };
      }
      return undefined;
    };
    const github = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/brewery': [
          { number: 12, labels: [], author: 'ann', title: 'Add a --json flag', body: 'Please.' },
        ],
      },
      instead,
    });
    const recorded = () => {
      const batch = createCommandLog({ store: f.store, recipes: f.setup.recipes })
        .state()
        .batches.get('12-1');
      return Object.values(batch?.pullRequestChecks ?? {}).flatMap((record) =>
        record.kind === 'finished' ? record.checks : [],
      );
    };
    let waits = 0;
    const code = await runServe(
      f.setup,
      f.shell({
        fetch: github.fetch,
        wait: async () => {
          waits++;
          if (recorded().length > 0 || waits > 40) f.controller.abort();
        },
      }),
    );
    return { code, checks: recorded(), asked };
  };

  it('marks a job that failed before the named step as failed before the tests', async () => {
    const { code, checks } = await served('Test');
    assert.equal(code, 0);
    assert.equal(checks[0]?.beforeTests, true);
  });

  it('reads no steps of a repository that names no test step, so its failure counts as before: regression test', async () => {
    const { code, checks, asked } = await served(undefined);
    assert.equal(code, 0);
    assert.equal(checks.length, 1);
    assert.equal(checks[0]?.beforeTests, undefined);
    assert.equal(
      asked.some((path) => path.endsWith('/actions/jobs/9')),
      false,
    );
  });
});
