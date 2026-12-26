// The Barkeeper's session beside its ordinary start: what it refuses to open over, the login of
// its agent, and what stays out of its environment. git, claude and the signals are fakes: no
// process starts.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { barkeeperEnv, barkeeperSettings } from '../../src/brewers/barkeeper-session.ts';
import { barkeeperFromCheckout, thisShell } from '../../src/cli/barkeeper-main.ts';
import { runCli } from '../../src/cli/run.ts';
import { undefinedAgent } from '../../src/cli/serve-config.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { FETCH_TIMEOUT_MS } from '../../src/workspace/attempt-worktrees-git.ts';
import { openSessionFolder } from '../../src/workspace/barkeeper-checkouts.ts';
import { runGitWith } from '../../src/workspace/git.ts';
import { type BarkeeperSession, barkeeperSession } from '../helpers/barkeeper-session.ts';
import { stopRecipes } from '../helpers/barkeeper-stops.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const opened: (BarkeeperSession | TempDir)[] = [];
const session = (): BarkeeperSession => {
  const made = barkeeperSession();
  opened.push(made);
  return made;
};
afterEach(() => {
  for (const each of opened.splice(0)) each.remove();
});

const writeLocal = (barkeeper: BarkeeperSession, text: string): void =>
  writeFileSync(join(barkeeper.brewery, '.foedrum', 'local.jsonc'), text);

describe("what the Barkeeper's session does not open over", () => {
  it('names a repository that .foedrum/local.jsonc names no clone of, and opens without it', async () => {
    const barkeeper = session();
    writeLocal(
      barkeeper,
      JSON.stringify({
        workRoot: barkeeper.workRoot,
        clones: { 'acme/web': barkeeper.clones.web },
      }),
    );
    const start = await barkeeper.open();
    assert.deepEqual(
      start.checkouts.map(({ repo }) => repo),
      ['acme/web'],
    );
    assert.deepEqual(
      barkeeper.said.filter((line) => line.includes('acme/api')),
      ['foedrum barkeeper: no checkout of acme/api: .foedrum/local.jsonc names no clone of it'],
    );
  });

  it('opens nothing where .foedrum/local.jsonc does not read, which would name the work root', async () => {
    const barkeeper = session();
    writeLocal(barkeeper, '{');
    const result = await barkeeper.run();
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /local\.jsonc/);
    assert.equal(barkeeper.starts.length, 0);
  });

  it('opens nothing where models.jsonc does not read', async () => {
    const barkeeper = session();
    writeFileSync(join(barkeeper.brewery, 'models.jsonc'), '{');
    const result = await barkeeper.run();
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /models\.jsonc/);
    assert.equal(barkeeper.starts.length, 0);
  });

  it("opens nothing where the sessions' folder cannot be listed", async () => {
    const barkeeper = session();
    mkdirSync(barkeeper.workRoot, { recursive: true });
    writeFileSync(join(barkeeper.workRoot, 'barkeeper'), 'a file, not a folder');
    const result = await barkeeper.run();
    assert.notEqual(result.exitCode, 0);
    assert.equal(barkeeper.starts.length, 0);
    assert.equal(barkeeper.made.length, 0);
  });

  it('says claude is not on the PATH, which it searches itself where no lookup is given', async () => {
    const barkeeper = session();
    const empty = makeTempDir('barkeeper-no-claude');
    opened.push(empty);
    const result = await barkeeperFromCheckout(barkeeper.brewery, {
      env: { PATH: empty.path },
      newWindow: false,
      barkeeper: { tty: true, home: barkeeper.home },
    });
    assert.deepEqual(result, {
      exitCode: 1,
      stdout: '',
      stderr: 'foedrum barkeeper: claude is not on the PATH\n',
    });
  });

  it('is refused by name where the program that runs the command opens no session', async () => {
    const store = openSqliteEventStore(':memory:');
    const result = await runCli(['barkeeper'], storeCliContext(store, stopRecipes));
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /^foedrum barkeeper: no session can open here\n$/);
  });
});

describe('the line for an agent that is not defined', () => {
  it('says no agent is defined where the merged files define none', () => {
    assert.equal(
      undefinedAgent({}, 'team'),
      'the agent "team" is not defined: models.jsonc defines no agent',
    );
  });
});

describe("this machine's terminal, for the Barkeeper's session", () => {
  it('says each line on standard error, so standard output stays the session', (t) => {
    const write = t.mock.method(process.stderr, 'write', () => true);
    thisShell().say('a line');
    write.mock.restore();
    assert.deepEqual(
      write.mock.calls.map((call) => call.arguments[0]),
      ['a line\n'],
    );
  });
});

describe("the login and the environment of the Barkeeper's session", () => {
  it("takes the agent's settings from models.jsonc and keeps its own variables over them", () => {
    const settings = barkeeperSettings({
      webAccess: false,
      checkouts: [],
      // An empty surface is the terminal's, with every right: the agent's must not take its place.
      agentSettings: {
        apiKeyHelper: 'print-login',
        env: { ANTHROPIC_BASE_URL: 'https://a.test', FOEDRUM_SURFACE: '' },
      },
    });
    assert.equal(settings.apiKeyHelper, 'print-login');
    const env: Record<string, string> = settings.env;
    assert.equal(env.ANTHROPIC_BASE_URL, 'https://a.test');
    assert.equal(env.FOEDRUM_SURFACE, 'barkeeper');
    assert.deepEqual(settings.permissions.ask, ['Bash(foedrum once *)']);
  });

  it('has no GitHub token, no login of the shell and no mode that would leave the hook out', () => {
    const made = 'x'.repeat(8);
    const left = [
      'GH_TOKEN',
      'GITHUB_TOKEN',
      'ANTHROPIC_API_KEY',
      'CLAUDE_CODE_SAFE_MODE',
      'CLAUDE_CODE_SIMPLE',
    ];
    const env = barkeeperEnv(
      { ...Object.fromEntries(left.map((name) => [name, made])), KEPT: 'yes', UNSET: undefined },
      'linux',
    );
    assert.deepEqual(
      [...left, 'UNSET'].filter((name) => name in env),
      [],
    );
    assert.equal(env.KEPT, 'yes');
  });
});

describe("a checkout of the Barkeeper's session", () => {
  it("gives its fetch and its worktree add a fetch's time limit, not git's shorter default", async () => {
    const dir = makeTempDir('barkeeper-checkout');
    opened.push(dir);
    const limits: [string | undefined, number | undefined][] = [];
    const exec: ExecProcess = async (_file, args, options) => {
      limits.push([args.find((arg) => arg === 'fetch' || arg === 'add'), options.timeoutMs]);
      return { exitCode: 0, stdout: '', stderr: '', output: '' };
    };
    const folder = await openSessionFolder(runGitWith(exec), dir.path, [
      { repo: 'acme/web', clone: dir.path, base: 'refs/remotes/origin/main' },
    ]);
    await folder.addCheckouts(new AbortController().signal, assert.fail);
    await folder.remove();
    assert.deepEqual(limits, [
      ['fetch', FETCH_TIMEOUT_MS],
      ['add', FETCH_TIMEOUT_MS],
    ]);
  });

  it('writes a symbolic link of the repository as a plain file, so none leads out of it', async () => {
    const dir = makeTempDir('barkeeper-checkout');
    opened.push(dir);
    let given: NodeJS.ProcessEnv = {};
    const exec: ExecProcess = async (_file, args, options) => {
      if (args.includes('add')) given = options.env ?? {};
      return { exitCode: 0, stdout: '', stderr: '', output: '' };
    };
    const folder = await openSessionFolder(runGitWith(exec), dir.path, [
      { repo: 'acme/web', clone: dir.path, base: 'refs/remotes/origin/main' },
    ]);
    await folder.addCheckouts(new AbortController().signal, assert.fail);
    await folder.remove();
    const at = Object.keys(given).find((name) => given[name] === 'core.symlinks') ?? '';
    assert.equal(given[at.replace('KEY', 'VALUE')], 'false');
  });
});
