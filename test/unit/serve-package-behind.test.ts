// `foedrum serve` run from an installed package: the real shell of serve, started at a package with
// a commit file and no checkout, through runServe, then `foedrum status` on the store it left. Only
// GitHub and what would start a process are faked: gh asks a fake GitHub, and the lock, the state
// branch, the worktrees and the brewers are those of serve's other tests.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import { packageCommit } from '../../src/cli/package-behind.ts';
import { runServe, type ServeShell } from '../../src/cli/serve.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { serveShell } from '../../src/cli/serve-shell.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { fakeGit } from '../helpers/attempt-worktrees.ts';
import { cannedGhLogin, MADE_UP_GH, noDenylist } from '../helpers/canned-gh.ts';
import { flagValue, ghOver } from '../helpers/fake-gh.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { unchangedSanitizer } from '../helpers/order-secrets.ts';
import { config, local, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const COMMIT = 'a1'.repeat(20);
const BEHIND =
  /^foedrum serve: .*\b41 commits behind\b.*install the newest package and restart serve/;

type Init = Parameters<typeof globalThis.fetch>[1];

describe('foedrum serve of an installed package', () => {
  const f = serveFixture();
  let brewery: TempDir;
  beforeEach(() => {
    brewery = makeTempDir('serve-package');
    mkdirSync(join(brewery.path, '.foedrum'));
    mkdirSync(join(brewery.path, 'package', 'dist', 'cli'), { recursive: true });
    writeFileSync(
      join(brewery.path, 'package', 'dist', 'commit.json'),
      JSON.stringify({ commit: COMMIT }),
    );
  });
  afterEach(() => removeTree(brewery.path));

  /** The commit of the installed package, read from where its emitted reader lies. */
  const installed = () =>
    packageCommit(
      pathToFileURL(join(brewery.path, 'package', 'dist', 'cli', 'package-behind.js')).href,
    );

  interface Served {
    code: number;
    lines: string[];
    /** Each request of GitHub's compare: the host gh was told, its path and its signal. */
    compares: { host: string | undefined; path: string; signal: AbortSignal | undefined }[];
    /** Whether serve got as far as the wait after its first tick. */
    ticked: boolean;
  }

  /** Serves until the first wait, where `compare` answers GitHub's compare. */
  const serve = async (
    compare: (init: Init, stop: () => void) => Response,
    fields: Record<string, unknown> = {},
  ): Promise<Served> => {
    const workRoot = join(brewery.path, 'work');
    const ready = serveSetup(
      serveInputs({
        root: brewery.path,
        files: { ...serveInputs().files, config: config(fields), local: local({ workRoot }) },
      }),
    );
    const setup = ready.kind === 'ready' ? ready.setup : assert.fail(ready.problems.join('; '));
    const api = fakeGitHubApi({ login: 'ann', issues: { 'acme/brewery': [], 'acme/web': [] } });
    const signals = new Map<string, () => void>();
    const stop = () => signals.get('SIGINT')?.();
    // A Brewery on another host asks the same fake GitHub, at the paths of that host's API.
    const gh = ghOver(async (input, init) => {
      const url = String(input).replace(
        /^https:\/\/ghe\.example\/api(\/v3)?/,
        'https://api.github.com',
      );
      return url.includes('/compare/') ? compare(init, stop) : api.fetch(url, init);
    });
    const lines: string[] = [];
    let ticked = false;
    // The shell's timer and its watch of the settings files are left out: neither ends by itself
    // within one tick.
    const {
      timer: _timer,
      settings: _settings,
      ...real
    } = serveShell(setup, {
      root: brewery.path,
      git: fakeGit().git,
      out: (line) => lines.push(line),
      listen: (name, handler) => signals.set(name, handler),
      checkout: () => undefined,
      packageCommit: installed,
      gh: gh.exec,
    });
    const fakes = f.shell();
    const shell: ServeShell = {
      ...real,
      clock: () => t0,
      wait: async () => {
        ticked = true;
        stop();
      },
      lock: fakes.lock,
      stateBranch: fakes.stateBranch,
      worktrees: fakes.worktrees,
      merge: fakes.merge,
      push: fakes.push,
      runner: fakes.runner,
      sanitize: unchangedSanitizer,
      exec: fakes.exec,
      setup: fakes.setup,
      git: fakes.git,
      gh: gh.exec,
    };
    const code = await runServe(setup, shell);
    const compares = gh.calls
      .filter(({ args }) => args.some((arg) => arg.includes('/compare/')))
      .map(({ args, options }) => ({
        host: flagValue(args, '--hostname'),
        path: args.find((arg) => arg.includes('/compare/')) ?? '',
        signal: options.signal,
      }));
    return { code, lines, compares, ticked };
  };

  const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const behindBy41 = () => answer({ status: 'ahead', ahead_by: 41 });

  it('an installed package says how far it is behind main', async () => {
    const { code, lines } = await serve(behindBy41);
    assert.equal(code, 0, lines.join('\n'));
    const at = lines.findIndex((line) => BEHIND.test(line));
    // At its start: among the lines before the first batch work is told.
    assert.ok(at >= 0 && at < 3, lines.join('\n'));
    assert.equal(lines.filter((line) => BEHIND.test(line)).length, 1, lines.join('\n'));
  });

  it('records the count in the store, where foedrum status reads it', async () => {
    const { code, lines } = await serve(behindBy41);
    assert.equal(code, 0, lines.join('\n'));
    const { stdout, stderr } = await cliFromCheckout(['status'], brewery.path, {
      exec: cannedGhLogin(async (file) => {
        throw new Error(`status started ${file}`);
      }),
      resolve: (name) => (name === 'gh' ? MADE_UP_GH : `/made-up/bin/${name}`),
      denylist: noDenylist,
      env: {},
      checkout: () => undefined,
      packageCommit: installed,
    });
    assert.equal(stderr, '');
    assert.match(stdout, /\b41 commits behind\b.*install the newest package and restart serve/);
  });

  it("asks GitHub on github.com for Foedrum's own repository, not on the Brewery's host or for the Brewery", async () => {
    const { compares, lines } = await serve(behindBy41, {
      githubApi: 'https://ghe.example/api/v3',
    });
    assert.equal(compares.length, 1, lines.join('\n'));
    assert.equal(compares[0]?.host, 'github.com');
    assert.equal(
      compares[0]?.path.replace(/^\//, '').replace(/\?.*$/, ''),
      `repos/EdwinBekaert/foedrum/compare/${COMMIT}...main`,
    );
  });

  it('goes on when GitHub cannot be asked, and says so in one line', async () => {
    const { code, lines, ticked } = await serve(() => answer({ message: 'Bad Gateway' }, 502));
    assert.equal(code, 0, lines.join('\n'));
    assert.equal(
      lines.filter((line) => /could not [^\n]*GitHub/.test(line)).length,
      1,
      lines.join('\n'),
    );
    assert.equal(ticked, true);
  });

  it('stops the request it makes at its start on Ctrl+C', async () => {
    const { code, lines, compares } = await serve((init, stop) => {
      stop();
      // The request ends here when serve's stop reached it, and is answered when it did not.
      if (init?.signal?.aborted === true) throw new Error('the request was stopped');
      return behindBy41();
    });
    assert.equal(code, 0, lines.join('\n'));
    assert.equal(compares.length, 1, lines.join('\n'));
    assert.equal(compares[0]?.signal?.aborted, true);
    assert.equal(
      lines.some((line) => /commits? behind|could not/.test(line)),
      false,
      lines.join('\n'),
    );
  });
});
