// What cliFromCheckout wires into `foedrum status`: the heartbeat a serve left in the
// Brewery's own store, and the count of commits the checkout of Foedrum's code is behind
// origin/main, read from the last fetch with git through the process runner a test gives. Real
// files and no process: git answers from a fake runner that records each call.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import type { SlowLoop } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess, ExecResult } from '../../src/platform/processes.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { cannedGhLogin, MADE_UP_GH, noDenylist } from '../helpers/canned-gh.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const answer = (stdout: string, exitCode = 0, stderr = ''): ExecResult => ({
  exitCode,
  stdout,
  stderr,
  output: `${stdout}${stderr}`,
});
const madeUpPath = (name: string): string => (name === 'gh' ? MADE_UP_GH : `/made-up/bin/${name}`);
// Where Foedrum's code runs from: not the Brewery's folder, whose origin is the Brewery's repository.
const CODE_CHECKOUT = '/code/foedrum';

describe("cliFromCheckout: foedrum status, the serve of its Brewery and the checkout of Foedrum's code (#1376)", () => {
  let brewery: TempDir;
  let calls: { file: string; args: readonly string[]; cwd: string | undefined }[];
  beforeEach(() => {
    brewery = makeTempDir('status-serve-wiring');
    mkdirSync(join(brewery.path, '.foedrum'));
    calls = [];
  });
  afterEach(() => removeTree(brewery.path));

  /** A store with the events of an empty Brewery, as a serve left it: its heartbeat at `seen`. */
  const storeSeenAt = (seen: Date | undefined): void => {
    const writer = openSqliteEventStore(join(brewery.path, '.foedrum', 'index.db'));
    try {
      if (seen !== undefined) writer.withTransaction((tx) => tx.putServeSeen(seen));
    } finally {
      writer.close();
    }
  };

  /** git, as a fake runner answers it: `rev-list` with `count`, anything else with success. */
  const gitAnswering =
    (count: ExecResult): ExecProcess =>
    async (file, args, options) => {
      calls.push({ file, args, cwd: options?.cwd });
      return args.includes('rev-list') ? count : answer('');
    };

  const status = (exec: ExecProcess, checkout?: () => string | undefined) =>
    cliFromCheckout(['status'], brewery.path, {
      exec: cannedGhLogin(exec),
      resolve: madeUpPath,
      denylist: noDenylist,
      env: {},
      ...(checkout === undefined ? {} : { checkout }),
    });

  it("says no serve runs, from the heartbeat in the Brewery's store, with when it was last seen", async () => {
    storeSeenAt(new Date('2026-12-03T15:28:41.000Z'));
    const { exitCode, stdout, stderr } = await status(gitAnswering(answer('0\n')));
    assert.equal(stderr, '');
    assert.equal(exitCode, 0);
    assert.equal(stdout.split('\n')[0], 'serve is not running (last seen 2026-12-03 15:28 UTC)');
  });

  it('says how far the checkout of the code is behind from git there, not in the Brewery, and fetches nothing', async () => {
    storeSeenAt(undefined);
    const { exitCode, stdout, stderr } = await status(
      gitAnswering(answer('3\n')),
      () => CODE_CHECKOUT,
    );
    assert.equal(stderr, '');
    assert.equal(exitCode, 0);
    assert.ok(
      stdout
        .split('\n')
        .includes(
          'this checkout is 3 commits behind origin/main: pull and restart serve to run them',
        ),
      stdout,
    );
    const counted = calls.filter(({ args }) => args.includes('rev-list'));
    assert.equal(counted.length, 1, JSON.stringify(calls));
    assert.equal(counted[0]?.file, 'git');
    assert.equal(counted[0]?.cwd, CODE_CHECKOUT);
    assert.deepEqual(
      calls.filter(({ args }) => args.includes('fetch')),
      [],
    );
    assert.equal(
      calls.some(({ cwd }) => cwd === brewery.path),
      false,
      JSON.stringify(calls),
    );
  });

  it('counts in the checkout this code lies in when it is given no other, never in the Brewery', async () => {
    storeSeenAt(undefined);
    await status(gitAnswering(answer('3\n')));
    // From the test's own place: a copy of the tree with no .git is no checkout, and runs no git.
    const own = resolve(import.meta.dirname, '..', '..');
    assert.deepEqual(
      calls.filter(({ args }) => args.includes('rev-list')).map(({ cwd }) => resolve(cwd ?? '')),
      existsSync(join(own, '.git')) ? [own] : [],
    );
  });

  it('says nothing of the checkout, and runs no git, where the code has none', async () => {
    storeSeenAt(undefined);
    const { exitCode, stdout, stderr } = await status(gitAnswering(answer('3\n')), () => undefined);
    assert.equal(stderr, '');
    assert.equal(exitCode, 0);
    assert.ok(stdout.split('\n').includes('No batches.'), stdout);
    assert.equal(stdout.includes('behind'), false, stdout);
    assert.deepEqual(
      calls.filter(({ file }) => file === 'git'),
      [],
    );
  });

  it('prints the batches and exits 0 where git cannot count: regression test', async () => {
    storeSeenAt(undefined);
    const { exitCode, stdout, stderr } = await status(
      gitAnswering(answer('', 128, "fatal: ambiguous argument 'HEAD..origin/main'\n")),
    );
    assert.equal(stderr, '');
    assert.equal(exitCode, 0);
    assert.ok(stdout.split('\n').includes('No batches.'), stdout);
    assert.equal(stdout.includes('behind'), false, stdout);
  });

  describe('the last slow loop of a serve (#1566)', () => {
    const slow = {
      at: new Date('2026-12-03T15:26:40.000Z'),
      ms: 61_000,
      slowest: [
        { part: 'tick' as const, ms: 61_000 },
        { part: 'drive' as const, batchId: '12-1', ms: 60_000 },
      ],
    };
    const SLOW_LINE =
      'the last slow loop of serve ended 2026-12-03 15:26 UTC and took 61 s; slowest: tick 61 s, drive 12-1 60 s';

    /** A store as a serve left it: its heartbeat at `seen` and the loop it recorded as slow. */
    const storeWithSlowLoop = (seen: Date, loop: SlowLoop | undefined): void => {
      const writer = openSqliteEventStore(join(brewery.path, '.foedrum', 'index.db'));
      try {
        writer.withTransaction((tx) => {
          tx.putServeSeen(seen);
          if (loop !== undefined) tx.putSlowLoop(loop);
        });
      } finally {
        writer.close();
      }
    };

    it('is said above the batches, after the line that says no serve runs', async () => {
      storeWithSlowLoop(new Date('2026-12-03T15:28:41.000Z'), slow);
      const { exitCode, stdout, stderr } = await status(
        gitAnswering(answer('0\n')),
        () => undefined,
      );
      assert.equal(stderr, '');
      assert.equal(exitCode, 0);
      const lines = stdout.split('\n');
      assert.equal(lines[0], 'serve is not running (last seen 2026-12-03 15:28 UTC)');
      assert.equal(lines[1], SLOW_LINE, stdout);
      assert.ok(lines.indexOf('No batches.') > 1, stdout);
    });

    it('names the parts of a tick that a serve recorded as the slowest (#1661)', async () => {
      storeWithSlowLoop(new Date('2026-12-03T15:28:41.000Z'), {
        ...slow,
        slowest: [
          { part: 'state branch flush' as const, ms: 61_000 },
          { part: 'effects' as const, batchId: '12-1', ms: 45_000 },
          { part: 'cleanup' as const, batchId: '13-1', ms: 30_000 },
        ],
      });
      const { exitCode, stdout, stderr } = await status(
        gitAnswering(answer('0\n')),
        () => undefined,
      );
      assert.equal(stderr, '');
      assert.equal(exitCode, 0);
      assert.equal(
        stdout.split('\n')[1],
        'the last slow loop of serve ended 2026-12-03 15:26 UTC and took 61 s; slowest: state branch flush 61 s, effects 12-1 45 s, cleanup 13-1 30 s',
        stdout,
      );
    });

    it('says nothing of a slow loop where a serve recorded none: regression test', async () => {
      storeSeenAt(new Date('2026-12-03T15:28:41.000Z'));
      const { exitCode, stdout, stderr } = await status(
        gitAnswering(answer('0\n')),
        () => undefined,
      );
      assert.equal(stderr, '');
      assert.equal(exitCode, 0);
      assert.equal(stdout.includes('slow loop'), false, stdout);
      assert.ok(stdout.split('\n').includes('No batches.'), stdout);
    });
  });
});
