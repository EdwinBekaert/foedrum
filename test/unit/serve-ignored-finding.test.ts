// The login `foedrum serve` reads from gh reaches the `ignored by` line of the pull request
// description and of the merge brief (ADR 0497), through runServe: a Taster's findings send the batch back once and then stop it, a
// person ignores the open finding as a terminal user whose computer name is not a login, and the
// pull request opens past it. serve's shell of serve.test.ts, a fake GitHub and a runner that ends
// each attempt itself; no process starts (ADR 0021).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { testGuidance } from '../helpers/brewery-files.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { fakeGitHubApi, type Instead } from '../helpers/fake-github-api.ts';
import { FAKE_COMMIT } from '../helpers/fake-worktrees.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { brewer, config, local, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

const taster = `---
{
  "name": "taster",
  "description": "Reviews the change.",
  "version": 1,
  "inputs": [{ "name": "order", "from": "order" }],
  "output": { "doc": "taste.md", "schema": "tasting" },
  "produces": "report",
  "tools": { "allow": ["Read"] },
  "access": "read",
  "tree": "task",
  "deadline": "10m",
  "maxAttempts": 1
}
---
Review the change made for the order in {order}.
`;
const recipe = JSON.stringify({
  name: 'ale',
  type: 'brew',
  description:
    'Brews an order, tastes it once more after a round back, and opens its pull request.',
  guidance: testGuidance,
  steps: [
    brewerStep('brew', 'cellarman', { model: 'light', effort: 'small' }),
    brewerStep('taste', 'taster', {
      lens: 'diff/correctness',
      model: 'light',
      effort: 'small',
      onFindings: { goto: 'brew', maxRounds: 1 },
    }),
    { action: 'openPullRequest' },
  ],
  testFirst: false,
});
const findings = [
  {
    file: 'src/a.ts',
    line: 3,
    severity: 'major',
    why: 'The helper has a long name',
    introduced: true,
  },
];

describe('runServe', () => {
  const f = serveFixture();

  it("writes the login serve reads from gh in the pull request description's ignored line, not the terminal user name (ADR 0497)", async () => {
    const result = serveSetup(
      serveInputs({
        files: {
          ...serveInputs().files,
          config: config({}, {}),
          local: local({ workRoot: f.dir.path }),
          brewery: {
            recipes: [{ path: 'recipes/ale.jsonc', text: recipe }],
            brewers: [
              { path: 'brewers/cellarman.md', text: brewer },
              { path: 'brewers/taster.md', text: taster },
            ],
            lenses: [{ path: 'lenses/diff/correctness.md', text: '# Lens: correctness\n' }],
          },
        },
      }),
    );
    assert.ok(result.kind === 'ready', JSON.stringify(result));
    const log = createCommandLog({ store: f.store, recipes: result.setup.recipes });
    log.issue({ kind: 'order', batchId: '13-1', order: { issue: 13 } }, t0);
    log.issue(
      { kind: 'route', batchId: '13-1', recipe: 'ale', reason: 'label', source: 'label' },
      t0,
    );
    // Every taste asks for changes: the first sends the batch back, the second stops it.
    const runner = fakeBrewerRunner(({ ref }) =>
      ref.stepId === 'taste'
        ? behave.succeedWith({ verdict: 'changes', findings }, 'Asks for changes')
        : behave.succeed('Brewed'),
    );
    // The head of the pull request and its one passed check, which let the merge brief be posted.
    const checks = (_method: string, url: URL): Instead | undefined => {
      if (/^\/repos\/acme\/web\/pulls\/\d+$/.test(url.pathname)) {
        return { status: 200, body: { state: 'open', head: { sha: FAKE_COMMIT } } };
      }
      if (url.pathname.endsWith(`/commits/${FAKE_COMMIT}/check-runs`)) {
        const run = { name: 'ci', status: 'completed', conclusion: 'success', html_url: null };
        return { status: 200, body: { total_count: 1, check_runs: [run] } };
      }
      if (url.pathname.endsWith(`/commits/${FAKE_COMMIT}/status`)) {
        return { status: 200, body: { statuses: [] } };
      }
      return undefined;
    };
    const github = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/brewery': [12, 13].map((number) => ({
          number,
          labels: [],
          author: 'ann',
          title: 'Add a flag',
          body: 'Add a flag.',
        })),
      },
      instead: checks,
    });
    const briefs = () =>
      [...github.comments.values()].flatMap((comments) =>
        comments.filter(({ body }) => body.includes('brief.1')).map(({ body }) => body),
      );
    let answered = false;
    const code = await runServe(
      // No wait between reads of the pull request's checks, as serve.test.ts's merge brief tests.
      { ...result.setup, intake: { ...result.setup.intake, pollEveryMs: 0 } },
      f.shell({
        fetch: github.fetch,
        push: (repository) =>
          fakeBranchPush({
            remoteTip: async () => (f.pushes.length > 0 ? FAKE_COMMIT : undefined),
            push: async (commit, branch) => {
              f.pushes.push(`${repository.repo} ${commit} ${branch}`);
            },
          }),
        mergeTree: () => async () => ({ kind: 'clean' }),
        runner: () => runner,
        wait: async () => {
          f.calls.push('wait');
          const batch = log.state().batches.get('13-1');
          if (batch?.lane.kind === 'stuck' && !answered) {
            answered = true;
            const decision = log.issue(
              {
                kind: 'answer',
                batchId: '13-1',
                answers: [],
                findings: { fix: [], ignore: [1] },
                by: 'jdoe-mbp',
                via: 'terminal',
              },
              t0,
            );
            assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
          }
          if (briefs().length > 0 || f.calls.length > 200) f.controller.abort();
        },
      }),
    );
    assert.equal(code, 0, f.lines.join('\n'));
    assert.equal(log.state().batches.get('13-1')?.lane.kind, 'on_tap', f.lines.join('\n'));
    const [pull] = github.pulls;
    assert.ok(pull !== undefined, 'a pull request is opened');
    assert.match(pull.body, /\n## What the review left\n/);
    assert.match(
      pull.body,
      /\ntaste: ignored by ann: major in src\/a\.ts:3: The helper has a long name\n/,
    );
    assert.doesNotMatch(pull.body, /jdoe-mbp/);
    // The merge brief names the same login (ADR 0497).
    const [brief] = briefs();
    assert.ok(brief !== undefined, `a merge brief is posted: ${f.lines.join('\n')}`);
    assert.match(brief, /ignored by ann: /);
    assert.doesNotMatch(brief, /jdoe-mbp/);
  });
});
