// `foedrum serve` hands the check runner a repository's own systemRun from foedrum.jsonc, so a proven
// Dependabot bump runs that line and not the default `npm start`: dropping the field from serve's
// wiring fails here. In-memory store, a fake GitHub and a fake process runner; no process.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { type ServeSetup, serveSetup } from '../../src/cli/serve-config.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { PULL_REQUEST_RECIPE } from '../../src/engine/pull-request-claims.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { DEPENDABOT, WEB_FLOW } from '../helpers/bump-facts.ts';
import { fakeGitHubApi, headOf } from '../helpers/fake-github-api.ts';
import { claimOrigin } from '../helpers/pull-request-claim.ts';
import { config, local, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

describe("serve and a repository's own systemRun", () => {
  const f = serveFixture();
  const { shell } = f;
  const { defaults } = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));

  const setupOf = (systemRun: unknown): ServeSetup => {
    const files = serveInputs().files;
    const result = serveSetup(
      serveInputs({
        files: {
          ...files,
          config: config({}, { alias: 'web', intake: { labels: ['foedrum'] }, systemRun }),
          local: local({ workRoot: f.dir.path }),
          brewery: { ...files.brewery, ...(defaults === undefined ? {} : { defaults }) },
        },
      }),
    );
    return result.kind === 'ready'
      ? { ...result.setup, sandbox: true }
      : assert.fail(result.problems.join('\n'));
  };

  /** What the checks and the system run executed for a proven bump of acme/web, in order. */
  const serveBump = async (systemRun: unknown): Promise<string[]> => {
    const empty = openSqliteEventStore(':memory:');
    const store: EventStore = { ...empty, close: () => {} };
    f.store = store;
    f.setup = setupOf(systemRun);
    const commit = {
      sha: 'a'.repeat(40),
      author: { login: DEPENDABOT },
      committer: { login: WEB_FLOW },
      commit: { verification: { verified: true } },
    };
    const github = fakeGitHubApi({
      login: DEPENDABOT,
      issues: { 'acme/brewery': [], 'acme/web': [] },
      instead: (method, url) => {
        if (method !== 'GET') return undefined;
        if (/\/pulls\/\d+\/commits$/.test(url.pathname)) return { status: 200, body: [commit] };
        if (/\/pulls\/\d+\/files$/.test(url.pathname)) {
          return { status: 200, body: [{ filename: 'package.json' }] };
        }
        return undefined;
      },
    });
    const opened = await github.fetch('https://api.github.com/repos/acme/web/pulls', {
      method: 'POST',
      body: JSON.stringify({ title: 'Bump', head: 'dependabot/npm', base: 'main', body: 'Bumps' }),
    });
    assert.equal(opened.status, 201);
    const number = github.pulls.at(-1)?.number ?? assert.fail('no pull request was opened');
    github.issues['acme/web']?.push({
      number,
      labels: [],
      author: DEPENDABOT,
      title: 'Bump',
      body: 'Bumps',
    });
    const batchId = `web-${number}`;
    const log = createCommandLog({ store, recipes: f.setup.recipes });
    const order = {
      kind: 'order_again',
      batchId,
      order: { issue: number, repo: 'acme/web' },
      by: 'ann',
      via: 'terminal',
      claimedPullRequest: claimOrigin(headOf(number)),
    } as const;
    assert.equal(log.issue(order, t0).kind, 'accepted');
    const route = { kind: 'route', batchId, recipe: PULL_REQUEST_RECIPE, source: 'label' } as const;
    assert.equal(log.issue({ ...route, reason: 'label' }, t0).kind, 'accepted');

    const ran: string[] = [];
    const exec: ExecProcess = async (file) => {
      ran.push(file);
      return { exitCode: 0, stdout: 'ok 1\n', stderr: '', output: 'ok 1\n' };
    };
    const skipped = () =>
      createCommandLog({ store, recipes: f.setup.recipes }).state().batches.get(batchId)?.skipped;
    let now = t0.getTime();
    const code = await runServe(
      f.setup,
      shell({
        fetch: github.fetch,
        exec,
        clock: () => new Date(now),
        wait: async () => {
          f.calls.push('wait');
          now += 5000;
          await new Promise((resolve) => setTimeout(resolve, 1));
          if (skipped()?.has('taste') === true || f.calls.length > 200) f.controller.abort();
        },
      }),
    );
    assert.equal(code, 0);
    return ran;
  };

  // The check runner reads the real platform, and on native Windows nothing sandboxes the head.
  const sandboxed =
    process.platform === 'win32' && 'the head runs only where an OS sandbox holds it';

  it("runs the repository's own systemRun command after the checks, not npm start", {
    skip: sandboxed,
  }, async () => {
    const ran = await serveBump({ command: 'npm run demo' });
    assert.equal(ran.at(-1), 'npm run demo', ran.join('\n'));
    assert.ok(!ran.includes('npm start'), ran.join('\n'));
  });
});
