// What cliFromCheckout wires into `foedrum status` for #1376: the heartbeat a serve left in the
// Brewery's own store, and the count of commits the checkout is behind origin/main, read from the
// last fetch with git through the process runner a test gives. Real files and no process: git
// answers from a fake runner that records each call (ADR 0021, ADR 0362).

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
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

describe('cliFromCheckout: foedrum status and the serve and the checkout of its Brewery (#1376)', () => {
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

  const status = (exec: ExecProcess) =>
    cliFromCheckout(['status'], brewery.path, {
      exec: cannedGhLogin(exec),
      resolve: madeUpPath,
      denylist: noDenylist,
    });

  it("says no serve runs, from the heartbeat in the Brewery's store, with when it was last seen", async () => {
    storeSeenAt(new Date('2026-12-03T15:28:41.000Z'));
    const { exitCode, stdout, stderr } = await status(gitAnswering(answer('0\n')));
    assert.equal(stderr, '');
    assert.equal(exitCode, 0);
    assert.equal(stdout.split('\n')[0], 'serve is not running (last seen 2026-12-03 15:28 UTC)');
  });

  it('says how far the checkout is behind from git in the checkout, and fetches nothing', async () => {
    storeSeenAt(undefined);
    const { exitCode, stdout, stderr } = await status(gitAnswering(answer('3\n')));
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
    assert.equal(counted[0]?.cwd, brewery.path);
    assert.deepEqual(
      calls.filter(({ args }) => args.includes('fetch')),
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
});
