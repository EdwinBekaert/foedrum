// What cliFromCheckout wires into `foedrum status --watch` for the checkout behind origin/main (ADR
// 0532): the count git gives in the checkout of Foedrum's code, read once, with no fetch. A fake runner
// answers git and starts nothing (ADR 0021, ADR 0362).

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import type { TerminalStream } from '../../src/cli/live-terminal.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess, ExecResult } from '../../src/platform/processes.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { cannedGhLogin, MADE_UP_GH, noDenylist } from '../helpers/canned-gh.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const answer = (stdout: string): ExecResult => ({
  exitCode: 0,
  stdout,
  stderr: '',
  output: stdout,
});
const madeUpPath = (name: string): string => (name === 'gh' ? MADE_UP_GH : `/made-up/bin/${name}`);
// Where Foedrum's code runs from: not the Brewery's folder, whose origin is the Brewery's repository.
const CODE_CHECKOUT = '/code/foedrum';

describe('cliFromCheckout: the board of foedrum status --watch and the checkout behind origin/main (ADR 0532)', () => {
  let brewery: TempDir;
  beforeEach(() => {
    brewery = makeTempDir('status-watch-wiring');
    mkdirSync(join(brewery.path, '.foedrum'));
    // A serve that runs, so the board has only the line of the checkout above its header.
    const writer = openSqliteEventStore(join(brewery.path, '.foedrum', 'index.db'));
    writer.withTransaction((tx) => tx.putServeSeen(new Date()));
    writer.close();
  });
  afterEach(() => removeTree(brewery.path));

  it("starts with the line of the count git gives in the checkout of the code, not the Brewery's, and fetches nothing", async () => {
    const calls: { args: readonly string[]; cwd: string | undefined }[] = [];
    const exec: ExecProcess = async (_file, args, options) => {
      calls.push({ args, cwd: options?.cwd });
      return answer(args.includes('rev-list') ? '3\n' : '');
    };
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
      exec: cannedGhLogin(exec),
      resolve: madeUpPath,
      denylist: noDenylist,
      board: { stream, env: { TERM: 'xterm' } },
      checkout: () => CODE_CHECKOUT,
    });
    assert.deepEqual(result, { exitCode: 0, stdout: '', stderr: '' });
    assert.equal(
      writes[0],
      'this checkout is 3 commits behind origin/main: pull and restart serve to run them',
    );
    const counted = calls.filter(({ args }) => args.includes('rev-list'));
    assert.equal(counted.length, 1, JSON.stringify(calls));
    assert.equal(counted[0]?.cwd, CODE_CHECKOUT);
    assert.equal(
      calls.some(({ cwd }) => cwd === brewery.path),
      false,
      JSON.stringify(calls),
    );
    assert.equal(
      calls.some(({ args }) => args.includes('fetch')),
      false,
    );
  });
});
