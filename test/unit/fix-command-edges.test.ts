// What `foedrum fix` and `foedrum checkout` refuse, and what a checkout does with a clone it lacks
// or a head it already holds. A fake GitHub and a fake git; no process starts.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import type { CliContext, CliResult } from '../../src/cli/run.ts';
import { FOEDRUM_DEFAULTS } from '../../src/engine/brewery-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { addHeadCheckout, isSessionFolder } from '../../src/workspace/barkeeper-checkouts.ts';
import type { Git } from '../../src/workspace/git.ts';
import { ok } from '../helpers/attempt-worktrees.ts';
import { append } from '../helpers/barkeeper.ts';
import { type BarkeeperSession, barkeeperSession } from '../helpers/barkeeper-session.ts';
import { openedOnTap } from '../helpers/open-pull-request.ts';
import { verdictBrewery } from '../helpers/review-verdict.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';

const HEAD = '12'.repeat(20);

describe('what foedrum fix refuses', () => {
  const w = verdictBrewery();

  const cli = (argv: string[], overrides: Partial<CliContext> = {}): Promise<CliResult> =>
    w.cli(argv, {
      brewers: () => ({
        brewers: [{ name: 'nipper', path: join(FOEDRUM_DEFAULTS, 'brewers', 'nipper.md') }],
        step: () => undefined,
      }),
      ...overrides,
    });
  const no = (result: CliResult, why: RegExp): void => {
    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.match(result.stderr, why);
  };

  it('shows no fix of a pull request the Brewery did not open', async () => {
    await w.serve();

    no(await cli(['fix', 'web#99', '--show']), /no pull request the Brewery opened/);
  });

  it('takes no order that says nothing a brewer may read', async () => {
    await w.serve();
    const key = ['ghp', 'a1B2'.repeat(9)].join('_');
    const count = w.events();

    no(await cli(['fix', w.target(), 'nipper', key]), /says nothing a brewer may read/);
    assert.equal(w.events(), count);
  });

  it('says why the files of the batch could not be read, where it then refuses', async () => {
    await w.serve();
    const overrides = { pinFiles: async () => 'the repository could not be reached' };

    no(
      await cli(['fix', w.target(), '--approve', '1f'.repeat(20)], overrides),
      /could not be reached/,
    );
  });

  it('ends a fix of a repository serve no longer has', async () => {
    await w.serve();
    assert.equal((await cli(['fix', w.target(), 'nipper', 'one sentence'])).exitCode, 0);
    w.f.setup = { ...w.f.setup, repositories: [] };
    await w.serve({ fixSession: async () => assert.fail('a session ran') });

    const shown = await cli(['fix', w.target(), '--show']);
    assert.match(shown.stdout, /no longer names its repository/);
  });
});

describe('a head checkout that is not made', () => {
  const opened: BarkeeperSession[] = [];
  afterEach(() => {
    for (const each of opened.splice(0)) each.remove();
  });

  it('is refused for a folder that is no session of the work root', async () => {
    const barkeeper = barkeeperSession();
    opened.push(barkeeper);
    const store = openSqliteEventStore(join(barkeeper.brewery, '.foedrum', 'index.db'));
    append(store, openedOnTap('b1', 'ale', HEAD));
    store.close();
    const result = await barkeeper.command(['checkout', 'api#1'], {
      PATH: '/made-up/bin',
      HOME: barkeeper.home,
      FOEDRUM_SURFACE: 'barkeeper',
      FOEDRUM_BARKEEPER_SESSION: barkeeper.root,
    });

    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.match(result.stderr, /Barkeeper's session/);
    assert.deepEqual(barkeeper.made, []);
  });

  it('is refused for a session folder named outside the surface of the Barkeeper', async () => {
    const barkeeper = barkeeperSession();
    opened.push(barkeeper);
    const store = openSqliteEventStore(join(barkeeper.brewery, '.foedrum', 'index.db'));
    append(store, openedOnTap('b1', 'ale', HEAD));
    store.close();
    const folder = join(barkeeper.workRoot, 'barkeeper', 'session');
    mkdirSync(join(folder, 'heads'), { recursive: true });
    const result = await barkeeper.command(['checkout', 'api#1'], {
      PATH: '/made-up/bin',
      HOME: barkeeper.home,
      FOEDRUM_BARKEEPER_SESSION: folder,
    });

    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.match(result.stderr, /Barkeeper's session/);
    assert.deepEqual(barkeeper.made, []);
  });

  it('takes for a session no folder of the work root that holds no folder of heads', () => {
    const dir = makeTempDir('session-folder');
    const folder = join(dir.path, 'barkeeper', 'made-by-hand');
    mkdirSync(folder, { recursive: true });
    const answer = isSessionFolder(dir.path, folder);
    dir.remove();

    assert.equal(answer, false);
  });

  const noGit: Git = async () => assert.fail('git ran');

  it('needs a clone of the repository', async () => {
    const source = { repo: 'acme/web', clone: undefined, base: '' };

    await assert.rejects(
      addHeadCheckout(noGit, '/nowhere', source, 12, HEAD),
      /names no clone of it/,
    );
  });

  it('is the one the session holds when the head was checked out already', async () => {
    const calls: string[][] = [];
    const dir = makeTempDir('head-checkout');
    const git: Git = async (_cwd, args) => {
      calls.push([...args]);
      const path = args.includes('add') ? args.at(-2) : undefined;
      if (path !== undefined) mkdirSync(path, { recursive: true });
      return ok();
    };
    const source = { repo: 'acme/web', clone: dir.path, base: '' };
    const first = await addHeadCheckout(git, dir.path, source, 12, HEAD);
    const made = calls.length;
    const second = await addHeadCheckout(git, dir.path, source, 12, HEAD);
    dir.remove();

    assert.equal(second, first);
    assert.equal(calls.length, made);
  });

  it('is made again, not handed out, after git was cut off halfway', async () => {
    const calls: string[] = [];
    const dir = makeTempDir('head-checkout-cut');
    let cut = true;
    const git: Git = async (_cwd, args) => {
      const path = args.includes('add') ? args.at(-2) : undefined;
      calls.push(args.filter((arg) => !arg.startsWith('-')).join(' '));
      if (path === undefined) return ok();
      mkdirSync(path, { recursive: true });
      if (!cut) return ok();
      writeFileSync(join(path, 'partial.js'), '');
      return { ...ok(), code: 128 };
    };
    const source = { repo: 'acme/web', clone: dir.path, base: '' };
    await assert.rejects(addHeadCheckout(git, dir.path, source, 12, HEAD), /git worktree failed/);
    cut = false;
    calls.length = 0;
    const made = await addHeadCheckout(git, dir.path, source, 12, HEAD);
    const left = existsSync(join(made, 'partial.js'));
    dir.remove();

    assert.equal(left, false);
    assert.ok(calls[0]?.startsWith('worktree remove'), calls.join('\n'));
    assert.ok(calls.at(-1)?.startsWith('worktree add'), calls.join('\n'));
  });
});
