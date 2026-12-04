// `foedrum serve` (ADR 0063) as the real program, opt-in with FOEDRUM_REAL_CLAUDE=1 (ADR 0057): it
// brews one real step end to end on a throwaway Brewery: a labelled issue the intake orders and
// routes from a fake GitHub (ADR 0068) that the real gh reaches with a synthetic login of the
// test's own (ADR 0073), the order's text from there too, the real claude runner against the fake
// Messages API (no login, no tokens), real attempt worktrees of the user's clone, and the state
// branch pushed back. It tests Foedrum's wiring, not claude. Its start refusing a folder that is
// no Brewery is a unit test in test/unit/serve-main.test.ts.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
// serve runs as a process of its own from main.ts. This import, erased at run time, lets a change
// to anything main.ts imports reach this test (scripts/affected-tests.ts, ADR 0399).
import type {} from '../../src/cli/main.ts';
import { execProcess } from '../../src/platform/processes.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';
import { listedPullRequest } from '../helpers/listed-pull-request.ts';
import { hangGuardMs } from '../helpers/load.ts';
import { realClaude } from '../helpers/real-claude.ts';
import { brewer, models, recipe } from '../helpers/serve-brewery.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';
import { type Route, SYNTHETIC_LOGIN, startFakeGitHubOverGh } from './fake-github-over-gh.ts';
import { type FakeMessagesApi, startFakeMessagesApi } from './fake-messages-api.ts';

// The labels of the rack check's listing, which the intake's never names.
const RACK_QUERY = 'labels=recipe%3Arack';
const main = join(import.meta.dirname, '..', '..', 'src', 'cli', 'main.ts');
const real = realClaude();

const git = (cwd: string, args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=t@example.com', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

/** A pull request the recipe's openPullRequest action asked for, as it was sent. */
interface Pull {
  title: string;
  head: string;
  base: string;
  body: string;
}

/**
 * The Brewery's one labelled issue and its listing, the login serve reads at its start, the
 * status comments it makes on the order's issue (ADR 0072), the target repository's pull
 * requests, each one opened pushed to `pulls` (ADR 0071), and a 404 for anything else.
 */
const brewerysIssue = (body: string, pulls: Pull[]): Route => {
  const login = 'cellar-bot';
  const comments = new Map<number, string>();
  // When the issue was opened, labelled and commented on, as GitHub dates each (ADR 0208, ADR 0368).
  const at = '2026-11-01T09:00:00Z';
  const commentOf = (id: number) => ({
    id,
    user: { login },
    body: comments.get(id),
    author_association: 'NONE',
    created_at: at,
    updated_at: at,
  });
  // A pull request as GitHub answers it, opened by the Brewery's login from acme/web itself.
  const opened = (pull: Pull, number: number) =>
    listedPullRequest({
      n: number,
      url: `https://github.com/acme/web/pull/${number}`,
      login,
      ref: pull.head,
      repo: 'acme/web',
    });
  return ({ method, path, body: text }, response) => {
    const answer = (status: number, value: unknown): true => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(value));
      return true;
    };
    const issue = {
      number: 12,
      title: 'Add a --json flag',
      state: 'open',
      user: { login: 'ann' },
      labels: ['recipe:stout'],
      body,
      created_at: at,
      issue_dependencies_summary: {
        blocked_by: 0,
        total_blocked_by: 0,
        blocking: 0,
        total_blocking: 0,
      },
    };
    const bare = path.split('?')[0] ?? '';
    // The order check's read of the issue's edits (ADR 0368): none since its approval.
    if (bare === '/graphql' && text.includes('userContentEdits')) {
      return answer(200, {
        data: {
          repository: {
            issue: {
              lastEditedAt: null,
              userContentEdits: { pageInfo: { hasNextPage: false }, nodes: [] },
            },
          },
        },
      });
    }
    // gh's own questions for its login: the API root and the viewer, which the fake answers.
    if (bare === '/' || bare === '/graphql') return undefined;
    // ann, one of the users, added its recipe label (ADR 0359).
    if (method === 'GET' && bare === '/repos/acme/brewery/issues/12/events') {
      return answer(200, [
        {
          id: 1,
          event: 'labeled',
          actor: { login: 'ann' },
          label: { name: 'recipe:stout' },
          created_at: at,
        },
      ]);
    }
    const comment = /^\/repos\/acme\/brewery\/issues\/comments\/(\d+)$/.exec(bare);
    const id = Number(comment?.[1]);
    const sent = (): string => (JSON.parse(text) as { body: string }).body;
    if (method === 'GET' && bare === '/user') return answer(200, { login });
    // The rack check's listing (ADR 0387): a rack issue opened just now, so serve opens none.
    if (method === 'GET' && bare === '/repos/acme/brewery/issues' && path.includes(RACK_QUERY)) {
      const rack = { ...issue, number: 7, title: 'Rack', labels: ['recipe:rack'] };
      return answer(200, [{ ...rack, created_at: new Date().toISOString() }]);
    }
    if (method === 'GET' && bare === '/repos/acme/brewery/issues') return answer(200, [issue]);
    if (method === 'GET' && bare === '/repos/acme/brewery/issues/12') return answer(200, issue);
    if (bare === '/repos/acme/brewery/issues/12/comments') {
      if (method === 'GET') return answer(200, [...comments.keys()].map(commentOf));
      if (method === 'POST') {
        comments.set(comments.size + 1, sent());
        return answer(201, commentOf(comments.size));
      }
    }
    // The openPullRequest action (ADR 0071): none from the bottle branch yet, then the one it opens.
    if (method === 'GET' && bare === '/repos/acme/web/pulls') {
      const head = new URLSearchParams(path.split('?')[1] ?? '').get('head');
      const listed = pulls.flatMap((pull, index) =>
        head === `acme:${pull.head}` ? [opened(pull, index + 1)] : [],
      );
      return answer(200, listed);
    }
    if (method === 'POST' && bare === '/repos/acme/web/pulls') {
      pulls.push(JSON.parse(text) as Pull);
      return answer(201, opened(pulls.at(-1) as Pull, pulls.length));
    }
    if (comment !== null && comments.has(id)) {
      if (method === 'GET') return answer(200, commentOf(id));
      if (method === 'PATCH') {
        comments.set(id, sent());
        return answer(200, commentOf(id));
      }
    }
    // The lane labels serve makes, puts on the order's issue and takes off it (ADR 0154), which
    // this test does not check: answered only so serve goes on.
    if (method === 'POST' && bare === '/repos/acme/brewery/labels') return answer(201, {});
    if (method === 'POST' && bare === '/repos/acme/brewery/issues/12/labels')
      return answer(200, []);
    if (method === 'DELETE' && /^\/repos\/acme\/brewery\/issues\/12\/labels\/[^/]+$/.test(bare)) {
      return answer(200, []);
    }
    return answer(404, { message: 'Not Found' });
  };
};

describe('foedrum serve brews one real step', { skip: real.kind === 'skip' && real.reason }, () => {
  let dir: TempDir;
  let api: FakeMessagesApi | undefined;
  let github: Awaited<ReturnType<typeof startFakeGitHubOverGh>> | undefined;
  beforeEach(() => {
    dir = makeTempDir('serve-real');
  });
  afterEach(async () => {
    await api?.close();
    await github?.close();
    await removeTree(dir.path);
  });

  it('from a labelled issue the intake orders and routes, through started and finished to on tap, pushed back', async () => {
    // The target repository: an origin and the user's clone of it.
    const seed = join(dir.path, 'seed');
    git(dir.path, ['init', '-q', '-b', 'main', seed]);
    writeFileSync(join(seed, 'readme.txt'), 'hello\n');
    git(seed, ['add', 'readme.txt']);
    git(seed, ['commit', '-q', '-m', 'Initial commit']);
    git(dir.path, ['clone', '-q', '--bare', seed, join(dir.path, 'web.git')]);
    const clone = join(dir.path, 'web');
    git(dir.path, ['clone', '-q', join(dir.path, 'web.git'), clone]);

    // The Brewery: its files on main, pushed to its origin, and the checkout serve runs in.
    const work = join(dir.path, 'work');
    mkdirSync(work);
    const ghConfig = join(dir.path, 'gh');
    mkdirSync(ghConfig);
    const pulls: Pull[] = [];
    github = await startFakeGitHubOverGh(ghConfig, brewerysIssue('Add a --json flag.', pulls));
    const files = join(dir.path, 'brewery-seed');
    git(dir.path, ['init', '-q', '-b', 'main', files]);
    const config = {
      brewery: 'acme/brewery',
      users: ['ann'],
      githubApi: 'http://api.github.localhost',
      repositories: {
        'acme/web': {
          checks: { build: null, typecheck: null, lint: null, format: null, test: null },
        },
      },
    };
    writeFileSync(join(files, 'foedrum.jsonc'), JSON.stringify(config, null, 2));
    writeFileSync(join(files, 'models.jsonc'), models());
    writeFileSync(join(files, '.gitignore'), '.foedrum/\n');
    mkdirSync(join(files, 'recipes'));
    mkdirSync(join(files, 'brewers'));
    writeFileSync(join(files, 'recipes', 'stout.jsonc'), recipe);
    writeFileSync(join(files, 'brewers', 'cellarman.md'), brewer);
    git(files, ['add', '.']);
    git(files, ['commit', '-q', '-m', 'The Brewery']);
    const origin = join(dir.path, 'brewery.git');
    git(dir.path, ['clone', '-q', '--bare', files, origin]);
    const brewery = join(dir.path, 'brewery');
    git(dir.path, ['clone', '-q', origin, brewery]);
    mkdirSync(join(brewery, '.foedrum'));
    writeFileSync(
      join(brewery, '.foedrum', 'local.jsonc'),
      JSON.stringify({ workRoot: work, clones: { 'acme/web': clone } }),
    );

    // The fake model commits a change in the attempt's worktree, as a brewer that produces commits
    // must (ADR 0074), with the clone's identity, then writes the out doc.
    git(clone, ['config', 'user.name', 'Brewer']);
    git(clone, ['config', 'user.email', 'brewer@example.com']);
    const worktree = join(realpathSync(work), 'acme.web', 'attempts', '12-1', 'brew', '1');
    api = await startFakeMessagesApi([
      { name: 'Write', input: { file_path: join(worktree, 'flag.txt'), content: '--json\n' } },
      { name: 'Bash', input: { command: 'git add flag.txt', description: 'Stage the flag' } },
      {
        name: 'Bash',
        input: { command: 'git commit -q -m "Brew the flag"', description: 'Commit it' },
      },
      {
        name: 'Write',
        input: {
          file_path: join(worktree, 'brew.md'),
          content: outDoc({ status: 'done', summary: 'Brewed' }),
        },
      },
    ]);
    const needed =
      /^(?:PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|APPDATA|LOCALAPPDATA)$/i;
    const inherited = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => needed.test(name)),
    );
    mkdirSync(join(dir.path, 'user'));
    // git's own global configuration: an identity for the brewer's commit, and the repository on
    // GitHub, which the base fetch and the noPush listing reach by its URL (ADR 0090), at the local
    // origin. Nothing of the user's global configuration takes part.
    const gitConfig = join(dir.path, 'gitconfig');
    writeFileSync(gitConfig, '');
    const setGlobal = (key: string, value: string) =>
      git(dir.path, ['config', '--file', gitConfig, key, value]);
    setGlobal('user.name', 'Test');
    setGlobal('user.email', 't@example.com');
    setGlobal(
      `url.${pathToFileURL(join(dir.path, 'web.git')).href}.insteadOf`,
      'https://github.com/acme/web.git',
    );
    const env = {
      ...inherited,
      GIT_CONFIG_GLOBAL: gitConfig,
      CLAUDE_CONFIG_DIR: join(dir.path, 'user'),
      ANTHROPIC_BASE_URL: api.url,
      ANTHROPIC_API_KEY: 'sk-ant-test-not-a-key',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      DISABLE_TELEMETRY: '1',
      // gh's way to the fake and its synthetic login; a token variable it must not use.
      HTTP_PROXY: github.env.HTTP_PROXY,
      HTTPS_PROXY: github.env.HTTPS_PROXY,
      GH_CONFIG_DIR: ghConfig,
      GH_TOKEN: 'from-the-environment-never-used',
    };

    // The batch's events on the Brewery's origin.
    const pushed = (): string => {
      try {
        return git(dir.path, [
          '--git-dir',
          origin,
          'show',
          'foedrum/state:batches/12-1/events.jsonl',
        ]);
      } catch {
        return '';
      }
    };
    const stop = new AbortController();
    const serving = execProcess(process.execPath, [main, 'serve'], {
      cwd: brewery,
      env,
      signal: stop.signal,
      // Only a guard against a hang (ADR 0070): a loaded machine may take its time, and the loop
      // below ends when this ends serve.
      timeoutMs: 5 * hangGuardMs,
    });
    let ended = false;
    void serving.then(() => {
      ended = true;
    });
    while (!pushed().includes('"batch.on_tap"') && !ended) {
      await sleep(250);
    }
    stop.abort();
    const result = await serving;

    const types = pushed()
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => (JSON.parse(line) as { event: { type: string } }).event.type);
    // The status comment's revisions are effects whose place depends on the ticks (ADR 0072).
    assert.ok(
      types.includes('effect.applied'),
      `${types.join(', ')}\n${result.stdout}\n${result.stderr}`,
    );
    assert.deepStrictEqual(
      types.filter((type) => type !== 'effect.applied'),
      [
        'batch.ordered',
        'batch.recipe_chosen',
        'step.scheduled',
        // The driver first takes the new batch with its first attempt not started: it moves that
        // attempt's deadline on (#1181).
        'step.rescheduled',
        'step.started',
        'step.finished',
        // The openPullRequest action (ADR 0071, ADR 0084).
        'step.scheduled',
        'step.started',
        'step.finished',
        'batch.on_tap',
      ],
      `${result.stdout}\n${result.stderr}`,
    );
    // The brewer's commit went to the bottle branch of the target repository's origin, and the
    // pull request asks for it to go into main, closing the Brewery's issue.
    const branch = 'foedrum/acme.brewery/12-1/acme.web';
    const pushedTip = git(dir.path, [
      '--git-dir',
      join(dir.path, 'web.git'),
      'log',
      '-1',
      '--format=%s',
      branch,
    ]);
    assert.equal(pushedTip.trim(), 'Brew the flag');
    assert.deepStrictEqual(
      pulls.map(({ head, base, title }) => ({ head, base, title })),
      [{ head: branch, base: 'main', title: 'Add a --json flag' }],
    );
    // How this was brewed is one line (ADR 0451): no reports, no handovers, so the body ends with the
    // draft line and the marker. The brewers' time is not pinned: it differs from one machine to the next.
    const body = pulls[0]?.body ?? '';
    assert.match(
      body,
      /^## How this was brewed\n\nBrewed by Foedrum with the recipe stout: 1 attempt, /,
    );
    assert.match(
      body,
      /\nOpens as a draft: Foedrum marks it ready for review once its merge brief is posted\.\n\n<!-- foedrum:\[[^\]]*\] sha256:[0-9a-f]{16} -->$/i,
    );
    assert.doesNotMatch(body, /<details>|What each step reported|What the brewers handed over/);
    // Opened through the ledger, and the batch went on tap with the URL GitHub answered.
    const events = pushed()
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => (JSON.parse(line) as { event: Record<string, unknown> }).event);
    assert.ok(
      events.some((e) => e.type === 'effect.applied' && e.key === '["12-1","pull_request"]'),
      JSON.stringify(events),
    );
    assert.deepStrictEqual(events.find((e) => e.type === 'batch.on_tap')?.pullRequests, [
      'https://github.com/acme/web/pull/1',
    ]);
    assert.match(result.stdout, /^foedrum serve: brewing for acme\/brewery in /m);
    assert.match(result.stdout, /^foedrum serve: ordered acme\/brewery#12 as batch 12-1$/m);
    assert.match(result.stdout, /^foedrum serve: routed batch 12-1 to the recipe stout$/m);
    // The login came first, at serve's start (ADR 0072), then the listing and the order's text, all
    // through gh's own login, never the token variable; the text reached the model in nonce tags.
    const read = (github.requests ?? [])
      .filter(({ path }) => path !== '/' && path !== '/graphql' && !path.includes(RACK_QUERY))
      .map(({ path, authorization }) => [path.split('?')[0], authorization]);
    assert.deepStrictEqual(read[0], ['/user', `token ${SYNTHETIC_LOGIN}`]);
    assert.deepStrictEqual(
      read
        .filter(([path]) => /^\/repos\/acme\/brewery\/issues(?:\/12)?$/.test(path ?? ''))
        .slice(0, 2),
      [
        ['/repos/acme/brewery/issues', `token ${SYNTHETIC_LOGIN}`],
        ['/repos/acme/brewery/issues/12', `token ${SYNTHETIC_LOGIN}`],
      ],
    );
    // So did the pull request's lookup and its opening (ADR 0071, ADR 0073).
    const pullRequests = read.filter(([path]) => path === '/repos/acme/web/pulls');
    assert.ok(pullRequests.length >= 2, JSON.stringify(read));
    assert.ok(
      pullRequests.every(([, authorization]) => authorization === `token ${SYNTHETIC_LOGIN}`),
      JSON.stringify(pullRequests),
    );
    assert.match(
      api.bodies[0] ?? '',
      /untrusted-input-[0-9a-f]{32} source=\\"issue #12 body\\" name=\\"order\\">\\nAdd a --json flag\./,
    );
  });
});
