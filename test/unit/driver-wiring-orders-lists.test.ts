// The Brewery's lists a brewer can ask for (#1733) through the driver wiring `foedrum serve` and `brew`
// share, on serve's fixture: the other orders' issues are read through the shell's GitHub, the open
// pull requests of the order's repository too, and only a login in the Brewery's `users` gets its
// pull request listed, so dropping a reader or `users` from the wiring fails a test. No process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { stateWorktreePath } from '../../src/workspace/attempt-worktrees.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { brewer, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

const asking = brewer.replace(
  '"inputs": [{ "name": "order", "from": "order" }],',
  '"inputs": [{ "name": "order", "from": "order" }, { "name": "orders", "from": "orders" }, { "name": "openPullRequests", "from": "open-pull-requests" }],',
);

const listed = (n: number, login: string) => ({
  number: n,
  html_url: `https://github.com/acme/web/pull/${n}`,
  title: `Title of pull request ${n}`,
  body: `Body of pull request ${n}`,
  created_at: '2026-12-01T10:00:00Z',
  user: { login },
  head: { ref: `feature/${n}`, sha: 'c'.repeat(40), repo: { full_name: 'acme/web' } },
});

describe('wireDriver: the orders and the open pull requests a brewer asks for (#1733)', () => {
  const f = serveFixture();

  it("reads the other order's issue and the open pull requests of a login in users, through the shell's GitHub", async () => {
    const base = serveInputs();
    const parsed = serveSetup({
      ...base,
      files: {
        ...base.files,
        brewery: {
          ...base.files.brewery,
          brewers: [{ path: 'brewers/cellarman.md', text: asking }],
        },
      },
    });
    assert.ok(parsed.kind === 'ready', parsed.kind === 'ready' ? '' : parsed.problems.join('\n'));
    const setup = {
      ...parsed.setup,
      workRoot: f.dir.path,
      stateWorktree: stateWorktreePath(f.dir.path),
    };
    const api = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/brewery': [{ number: 12, labels: [], author: 'ann', title: 'T', body: 'B' }],
        'acme/web': [
          { number: 21, labels: [], author: 'alice', title: 'Dark theme', body: 'Please.' },
          { number: 22, labels: [], author: 'alice', title: 'Light theme', body: 'Please too.' },
        ],
      },
      instead: (method, url) => {
        if (method !== 'GET') return undefined;
        if (url.pathname === '/repos/acme/web/pulls') {
          return { status: 200, body: [listed(31, 'ann'), listed(32, 'mallory')] };
        }
        if (url.pathname === '/repos/acme/web/pulls/31/files') {
          return {
            status: 200,
            body: [{ filename: 'src/theme.ts', patch: '@@ -1 +1 @@\n-a\n+b' }],
          };
        }
        return undefined;
      },
    });
    const log = createCommandLog({ store: f.store, recipes: setup.recipes });
    for (const [batchId, issue] of [
      ['web-21', 21],
      ['web-22', 22],
    ] as const) {
      log.issue({ kind: 'order', batchId, order: { issue, repo: 'acme/web' } }, t0);
    }
    log.issue(
      { kind: 'route', batchId: 'web-21', recipe: 'stout', reason: 'label', source: 'label' },
      t0,
    );
    const { driver } = await wireDriver(
      setup,
      f.shell({ fetch: api.fetch }),
      { lock: f.lock },
      { takes: () => true, say: () => {}, report: () => {} },
    );
    await driver.tick();
    const prompt = f.plans.find((plan) => plan.prompt.includes('issue #21 body'))?.prompt ?? '';
    assert.match(prompt, /acme\/web#22/);
    assert.match(prompt, /Title of pull request 31/);
    assert.match(prompt, /src\/theme\.ts/);
    assert.doesNotMatch(prompt, /Title of pull request 32/);
    assert.ok(
      api.requests.every((request) => !request.includes('/pulls/32/files')),
      api.requests.join('\n'),
    );
  });
});
