// `foedrum serve` brews a claimed pull request with the guest-tasting recipe: serve's wiring hands
// the driver the Dependabot check and the check runner the isolation level, so dropping either from
// the wiring fails here. In-memory store, fake worktrees and a fake GitHub, which answers the
// Dependabot reads of the pull request; no process.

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

describe('serve and a claimed pull request brewed with guest-tasting', () => {
  const f = serveFixture();
  const { shell } = f;

  // The recipe, brewers and lenses Foedrum ships, which the serve helpers' own Brewery lacks.
  const { defaults } = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));

  const webSetup = (sandbox: boolean): ServeSetup => {
    const files = serveInputs().files;
    const result = serveSetup(
      serveInputs({
        files: {
          ...files,
          config: config({}, { alias: 'web', intake: { labels: ['foedrum'] } }),
          local: local({ workRoot: f.dir.path }),
          brewery: { ...files.brewery, ...(defaults === undefined ? {} : { defaults }) },
        },
      }),
    );
    return result.kind === 'ready'
      ? { ...result.setup, sandbox }
      : assert.fail(result.problems.join('\n'));
  };
  const state = () => createCommandLog({ store: f.store, recipes: f.setup.recipes }).state();

  /**
   * The pull request of acme/web that `author` opened, claimed at its own head and brewed with
   * guest-tasting, served at the isolation level `sandbox` says, with checks that all pass. GitHub's
   * commits and files of it are `commits` and `files`. Serve stops once the batch is stuck, its
   * Taster is skipped or a brewer is planned; what the checks ran, and the batch, are returned. With
   * `post`, a person answers post at the stop of the brief, and serve stops once the pull request
   * has a comment: those comments are returned too.
   */
  const serve = async (
    author: string,
    sandbox: boolean,
    commits: unknown[],
    files: unknown[],
    post = false,
  ) => {
    const empty = openSqliteEventStore(':memory:');
    const store: EventStore = { ...empty, close: () => {} };
    f.store = store;
    f.setup = webSetup(sandbox);
    const github = fakeGitHubApi({
      login: author,
      issues: { 'acme/brewery': [], 'acme/web': [] },
      instead: (method, url) => {
        if (method !== 'GET') return undefined;
        if (/\/pulls\/\d+\/commits$/.test(url.pathname)) return { status: 200, body: commits };
        if (/\/pulls\/\d+\/files$/.test(url.pathname)) return { status: 200, body: files };
        return undefined;
      },
    });
    const opened = await github.fetch('https://api.github.com/repos/acme/web/pulls', {
      method: 'POST',
      body: JSON.stringify({ title: 'Bump', head: 'dependabot/npm', base: 'main', body: 'Bumps' }),
    });
    assert.equal(opened.status, 201);
    const number = github.pulls.at(-1)?.number ?? assert.fail('no pull request was opened');
    github.issues['acme/web']?.push({ number, labels: [], author, title: 'Bump', body: 'Bumps' });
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
    const routed = log.issue({ ...route, reason: 'label' }, t0);
    assert.equal(routed.kind, 'accepted', JSON.stringify(routed));

    const ran: string[] = [];
    const exec: ExecProcess = async (file) => {
      ran.push(file);
      return { exitCode: 0, stdout: 'ok 1\n', stderr: '', output: 'ok 1\n' };
    };
    const batch = () => state().batches.get(batchId);
    const comments = () => github.comments.get(`acme/web#${number}`) ?? [];
    const done = () =>
      post
        ? comments().length > 0
        : batch()?.lane.kind === 'stuck' || batch()?.skipped?.has('taste') === true;
    const atBrief = () => {
      const lane = batch()?.lane;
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
          if (post && !answered && atBrief()) {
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
          if (done() || f.calls.length > 200) f.controller.abort();
        },
      }),
    );
    assert.equal(code, 0);
    return { batch: batch(), ran, comments: comments() };
  };

  const commit = (committer: string) => ({
    sha: 'a'.repeat(40),
    author: { login: DEPENDABOT },
    committer: { login: committer },
    commit: { verification: { verified: true } },
  });
  const bumpFiles = [{ filename: 'package.json' }, { filename: 'package-lock.json' }];

  // The check runner reads the real platform, and on native Windows nothing sandboxes the head.
  const sandboxed =
    process.platform === 'win32' && 'the head runs only where an OS sandbox holds it';

  it('skips the Taster of a Dependabot bump GitHub proves, and still runs the checks', {
    skip: sandboxed,
  }, async () => {
    const { batch, ran } = await serve(DEPENDABOT, true, [commit(WEB_FLOW)], bumpFiles);
    assert.ok(ran.length > 0, f.lines.join('\n'));
    assert.equal(batch?.skipped?.has('taste'), true, f.lines.join('\n'));
    assert.doesNotMatch(f.lines.join('\n'), /taste #1 failed/);
  });

  it('ends the batch of a Dependabot bump at its brief, and comments it once on the pull request when a person answers post', {
    skip: sandboxed,
  }, async () => {
    // The lock file is no change a person reads, so the brief counts the manifest's four lines.
    const changed = [
      { filename: 'package.json', additions: 3, deletions: 1 },
      { filename: 'package-lock.json', additions: 40, deletions: 30 },
    ];
    const { comments } = await serve(DEPENDABOT, true, [commit(WEB_FLOW)], changed, true);
    assert.equal(comments.length, 1, f.lines.join('\n'));
    const [comment] = comments;
    assert.match(
      comment?.body ?? '',
      /\*\*Read first:\*\* package\.json · effort 1 of 5 \(4 changed lines in 1 file\)\./,
    );
    assert.ok(comment?.body.includes('Bump'), comment?.body);
  });

  // The fixture's git cannot plan a Taster's attempt, so it ends failed: it was started, not skipped.
  // Its system run is skipped, which is the only step it skips.
  it('starts the Taster of a pull request whose commit another account committed', {
    skip: sandboxed,
  }, async () => {
    const { batch, ran } = await serve(DEPENDABOT, true, [commit('mallory')], bumpFiles);
    assert.deepEqual([...(batch?.skipped ?? [])], ['run'], f.lines.join('\n'));
    assert.ok(!ran.includes('npm start'), ran.join('\n'));
    assert.match(f.lines.join('\n'), /taste #1 failed/);
  });

  it('runs the system of a Dependabot bump GitHub proves after its checks, as npm start when the repository names no systemRun', {
    skip: sandboxed,
  }, async () => {
    const { batch, ran } = await serve(DEPENDABOT, true, [commit(WEB_FLOW)], bumpFiles);
    assert.equal(batch?.skipped?.has('taste'), true, f.lines.join('\n'));
    assert.equal(batch?.skipped?.has('run'), false, f.lines.join('\n'));
    // The run is the last thing started: every check ran before it.
    assert.equal(ran.at(-1), 'npm start', ran.join('\n'));
    assert.ok(ran.length > 1, ran.join('\n'));
  });

  it('ends the check step blocked, runs no check and plans no Taster at the permissions-only level', async () => {
    const { batch, ran } = await serve(DEPENDABOT, false, [commit(WEB_FLOW)], bumpFiles);
    assert.deepStrictEqual(ran, []);
    assert.equal(batch?.lane.kind, 'stuck', f.lines.join('\n'));
    assert.doesNotMatch(f.lines.join('\n'), /taste #1/);
  });
});
