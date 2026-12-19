// `foedrum serve` hands the guest brief a repository's own systemRun, so a proven Dependabot bump's
// brief shows the last `briefLines` lines of the build's output and of the run's log that the
// repository names, not the default 30: dropping the field from serve's wiring fails here.
// In-memory store, a fake GitHub and a fake process runner; no process.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { type ServeSetup, serveSetup } from '../../src/cli/serve-config.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { GUEST_BRIEF_QUESTION } from '../../src/engine/guest-brief.ts';
import { PULL_REQUEST_RECIPE } from '../../src/engine/pull-request-claims.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { DEPENDABOT, WEB_FLOW } from '../helpers/bump-facts.ts';
import { fakeGitHubApi, headOf } from '../helpers/fake-github-api.ts';
import { claimOrigin } from '../helpers/pull-request-claim.ts';
import { config, local, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

describe("serve and a repository's briefLines in the guest brief", () => {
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

  /** The brief comment of a proven bump of acme/web that a person answered post, once it is posted. */
  const briefOf = async (systemRun: unknown): Promise<string> => {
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
          return { status: 200, body: [{ filename: 'package.json', additions: 3, deletions: 1 }] };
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

    // Every command prints the same three lines, so the build's output and the run's log both do.
    const printed = 'compiled alpha\ncompiled beta\ncompiled gamma\n';
    const exec: ExecProcess = async () => ({
      exitCode: 0,
      stdout: printed,
      stderr: '',
      output: printed,
    });
    const comments = () => github.comments.get(`acme/web#${number}`) ?? [];
    const atBrief = () => {
      const lane = createCommandLog({ store, recipes: f.setup.recipes })
        .state()
        .batches.get(batchId)?.lane;
      return lane?.kind === 'stuck' && lane.reason.kind === 'guest_brief';
    };
    let answered = false;
    let now = t0.getTime();
    const code = await runServe(
      f.setup,
      shell({
        fetch: github.fetch,
        exec,
        clock: () => new Date(now),
        wait: async () => {
          f.calls.push('wait');
          if (!answered && atBrief()) {
            answered = true;
            const answer = createCommandLog({ store, recipes: f.setup.recipes }).issue(
              {
                kind: 'answer',
                batchId,
                by: 'ann',
                via: 'terminal',
                answers: [{ q: GUEST_BRIEF_QUESTION, answer: 'post' }],
              },
              t0,
            );
            assert.equal(answer.kind, 'accepted', JSON.stringify(answer));
          }
          now += 5000;
          await new Promise((resolve) => setTimeout(resolve, 1));
          if (comments().length > 0 || f.calls.length > 200) f.controller.abort();
        },
      }),
    );
    assert.equal(code, 0);
    assert.equal(comments().length, 1, f.lines.join('\n'));
    return comments()[0]?.body ?? '';
  };

  // The check runner reads the real platform, and on native Windows nothing sandboxes the head.
  const sandboxed =
    process.platform === 'win32' && 'the head runs only where an OS sandbox holds it';

  it('shows the last briefLines lines of the repository’s systemRun in the brief it posts', {
    skip: sandboxed,
  }, async () => {
    const body = await briefOf({ command: 'npm run demo', briefLines: 1 });
    assert.match(body, /Ready to merge/);
    assert.ok(body.includes('compiled gamma'), body);
    assert.ok(!body.includes('compiled beta'), body);
  });
});
