// What a merged batch leaves, through `foedrum serve`'s wiring: a finding of the security lens
// opens an issue in the Brewery and is named nowhere in the target repository, while the other
// findings go to its leftovers issue. serve's shell of serve.test.ts, a fake GitHub and a runner that
// ends each attempt itself; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { testGuidance } from '../helpers/brewery-files.ts';
import { eventBuilders } from '../helpers/events.ts';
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
  "tools": { "allow": ["read"] },
  "access": "read",
  "tree": "task",
  "deadline": "10m",
  "maxAttempts": 1
}
---
Review the change made for the order in {order}.
`;
const light = { model: 'light', effort: 'small' } as const;
const recipe = JSON.stringify({
  name: 'ale',
  type: 'brew',
  description: 'Brews an order, tastes it for security and then for bugs, and opens its PR.',
  guidance: testGuidance,
  steps: [
    brewerStep('brew', 'cellarman', light),
    brewerStep('taste', 'taster', {
      ...light,
      lens: 'diff/security',
      onFindings: { goto: 'brew', maxRounds: 1 },
    }),
    brewerStep('review', 'taster', {
      ...light,
      lens: 'diff/correctness',
      onFindings: { goto: 'brew', maxRounds: 1 },
    }),
    { action: 'openPullRequest' },
  ],
  testFirst: false,
});

/** A finding there before the change; none names a lens, as the step's is its lens. */
const there = (file: string, line: number, why: string) => ({
  file,
  line,
  severity: 'minor',
  why,
  introduced: false,
  confidence: 0.9,
});
const leftByBrewer = there('src/session.ts', 11, 'The admin check compares loosely');
const markedByTaster = there('src/reset.ts', 5, 'The reset link never expires');
const plain = there('src/old.ts', 9, 'The retry loop sleeps without a jitter');
const made = {
  file: 'src/made.ts',
  line: 3,
  severity: 'major',
  why: 'The helper has a long name',
  introduced: true,
  confidence: 0.9,
};
/** What only the two security findings say, the brewer's answer to one included. */
const secured = /compares loosely|never expires|predates this order|session\.ts|reset\.ts/;

describe('runServe', () => {
  const f = serveFixture();

  it('a pre-existing security finding opens a Brewery issue and is named nowhere in the target repository', async () => {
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
            lenses: [
              { path: 'lenses/diff/security.md', text: '# Lens: security\n' },
              { path: 'lenses/diff/correctness.md', text: '# Lens: correctness\n' },
            ],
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
    const approve = (...findings: object[]) =>
      behave.succeedWith({ verdict: 'approve', findings }, 'Approves');
    const answer = behave.succeedWith(
      {
        dispositions: [
          { file: made.file, line: made.line, disposition: 'fixed' },
          {
            file: leftByBrewer.file,
            line: leftByBrewer.line,
            disposition: 'pre-existing',
            why: 'The comparison predates this order',
          },
        ],
      },
      'Fixed one',
    );
    const asks = behave.succeedWith(
      { verdict: 'changes', findings: [made, leftByBrewer] },
      'Asks for changes',
    );
    const runner = fakeBrewerRunner(({ ref }) => {
      if (ref.stepId === 'brew') return ref.attempt === 1 ? behave.succeed('Brewed') : answer;
      if (ref.stepId === 'taste') return ref.attempt === 1 ? asks : approve(markedByTaster);
      return approve(plain);
    });
    let merged = false;
    // The head of the open pull request and its one passed check, which let the brief be posted.
    const checks = (_method: string, url: URL): Instead | undefined => {
      if (!merged && /^\/repos\/acme\/web\/pulls\/\d+$/.test(url.pathname)) {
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
    /** Every comment of the target repository, those on its pull request included. */
    const targetComments = (): string[] =>
      [...github.comments]
        .filter(([key]) => key.startsWith('acme/web#'))
        .flatMap(([, comments]) => comments.map(({ body }) => body));
    const briefed = () => targetComments().some((body) => body.includes('brief.1'));
    let sinceMerge = 0;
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
          const lane = log.state().batches.get('13-1')?.lane;
          const [pull] = github.pulls;
          if (merged) sinceMerge += 1;
          else if (lane?.kind === 'on_tap' && pull !== undefined && briefed()) {
            const [pullRequest] = lane.pullRequests;
            assert.ok(pullRequest !== undefined);
            merged = true;
            github.merge(pull.repo, pull.number, { sha: 'f'.repeat(40), at: t0.toISOString() });
            const event = eventBuilders['pull_request.ended']({
              batchId: '13-1',
              pullRequest,
              state: 'merged',
              at: t0.toISOString(),
            });
            log.issue({ kind: 'record', event }, t0);
          }
          if (sinceMerge >= 4 || f.calls.length > 200) f.controller.abort();
        },
      }),
    );
    assert.equal(code, 0, f.lines.join('\n'));
    const ran = [...(log.state().batches.get('13-1')?.steps.values() ?? [])].flatMap((step) =>
      [...step.attempts.values()].map((each) => `${step.id}: ${JSON.stringify(each)}`),
    );
    assert.ok(merged, `the pull request merged: ${f.lines.join('\n')}\n${ran.join('\n')}`);

    const inBrewery = (github.issues['acme/brewery'] ?? []).filter(({ labels }) =>
      labels.includes('foedrum:pre-existing'),
    );
    const filed = inBrewery.map(({ body }) => body).join('\n');
    assert.equal(inBrewery.length, 2, filed);
    assert.match(filed, /compares loosely/);
    assert.match(filed, /never expires/);
    assert.doesNotMatch(filed, /without a jitter/);

    const inTarget = github.issues['acme/web'] ?? [];
    const [pull] = github.pulls;
    assert.ok(pull !== undefined);
    const [leftovers] = inTarget;
    assert.equal(inTarget.length, 1);
    assert.deepStrictEqual(leftovers?.labels, ['foedrum:leftovers']);
    assert.match(leftovers?.body ?? '', /without a jitter/);
    assert.match(pull.body, /without a jitter/);
    const outside = [
      ...inTarget.map(({ title, body }) => `${title}\n${body}`),
      `${pull.title}\n${pull.body}`,
      ...targetComments(),
    ];
    for (const text of outside) assert.doesNotMatch(text, secured);
  });
});
