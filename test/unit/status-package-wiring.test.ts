// What cliFromCheckout wires into `foedrum status` and its watch board in an installed package: the
// count serve recorded in the Brewery's store, for the commit the package was built from, with no
// request to GitHub and no git. Real files and no process: a fake runner records each call.

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import type { TerminalStream } from '../../src/cli/live-terminal.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { cannedGhLogin, MADE_UP_GH, noDenylist } from '../helpers/canned-gh.ts';
import { installedPackage } from '../helpers/installed-package.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const COMMIT = 'a1'.repeat(20);
const OTHER = 'b2'.repeat(20);
const BEHIND = /\b41 commits behind\b.*install the newest package and restart serve/;

const madeUpPath = (name: string): string => (name === 'gh' ? MADE_UP_GH : `/made-up/bin/${name}`);

describe('cliFromCheckout: foedrum status of an installed package', () => {
  let brewery: TempDir;
  let calls: string[];
  beforeEach(() => {
    brewery = makeTempDir('status-package-wiring');
    mkdirSync(join(brewery.path, '.foedrum'));
    calls = [];
  });
  afterEach(() => removeTree(brewery.path));

  /** The store as a serve that runs left it, with the count it recorded for `COMMIT`. */
  const storeWithCount = (): void => {
    const writer = openSqliteEventStore(join(brewery.path, '.foedrum', 'index.db'));
    try {
      writer.withTransaction((tx) => {
        tx.putServeSeen(new Date());
        tx.putPackageBehind({ commit: COMMIT, behind: 41 });
      });
    } finally {
      writer.close();
    }
  };

  /** Every process the command starts, gh's own calls among them. */
  const recording = (): ExecProcess => {
    const canned = cannedGhLogin(async () => ({ exitCode: 0, stdout: '', stderr: '', output: '' }));
    return async (file, args, options) => {
      calls.push([file, ...args].join(' '));
      return canned(file, args, options);
    };
  };

  const options = (commit: string) => ({
    exec: recording(),
    resolve: madeUpPath,
    denylist: noDenylist,
    env: {},
    checkout: () => undefined,
    // Only where the package of `commit` lies: the read of its commit file is the command's own.
    packageModule: installedPackage(join(brewery.path, commit), commit),
  });

  it('says the recorded count for the installed package and for no other commit, asking GitHub nothing', async () => {
    storeWithCount();
    const same = await cliFromCheckout(['status'], brewery.path, options(COMMIT));
    assert.equal(same.stderr, '');
    assert.equal(same.exitCode, 0);
    assert.match(same.stdout, BEHIND);
    const other = await cliFromCheckout(['status'], brewery.path, options(OTHER));
    assert.equal(other.exitCode, 0);
    assert.ok(other.stdout.split('\n').includes('No batches.'), other.stdout);
    assert.doesNotMatch(other.stdout, /behind/);
    assert.deepEqual(calls, []);
  });

  it('closes the store it read the recorded count from', async () => {
    storeWithCount();
    const result = await cliFromCheckout(['status'], brewery.path, options(COMMIT));
    assert.match(result.stdout, BEHIND);
    // SQLite leaves WAL only while no other connection has the database open.
    const db = new DatabaseSync(join(brewery.path, '.foedrum', 'index.db'));
    try {
      const mode = db.prepare('PRAGMA journal_mode = DELETE').get();
      assert.deepEqual({ ...mode }, { journal_mode: 'delete' });
    } finally {
      db.close();
    }
  });

  it('starts the watch board with the recorded count, asking GitHub nothing', async () => {
    storeWithCount();
    const writes: string[] = [];
    // The stop comes once the board is on the terminal, as a Ctrl+C would.
    const stream: TerminalStream = {
      isTTY: true,
      columns: 100,
      rows: 30,
      on: () => {},
      off: () => {},
      cursorTo: () => true,
      moveCursor: () => true,
      clearLine: () => true,
      clearScreenDown: () => true,
      write: (text) => {
        writes.push(text);
        if (text === 'No live batches.') process.emit('SIGBREAK', 'SIGBREAK');
        return true;
      },
    };
    const result = await cliFromCheckout(['status', '--watch'], brewery.path, {
      ...options(COMMIT),
      board: { stream, env: { TERM: 'xterm' } },
    });
    assert.deepEqual(result, { exitCode: 0, stdout: '', stderr: '' });
    assert.match(writes[0] ?? '', BEHIND);
    assert.deepEqual(calls, []);
  });
});
