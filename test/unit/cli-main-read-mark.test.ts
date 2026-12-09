// The mark of a command that reads or changes the Brewery on standard error, through
// cliFromCheckout against real store files: a fake terminal that keeps every call made on it, and
// the gate it draws behind. gh answers from captured output over a runner that starts nothing, as in
// cli-main.test.ts. The mark's own drawing is in wait-mark.test.ts.

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import type { TerminalStream } from '../../src/cli/live-terminal.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { cannedGhLogin, MADE_UP_GH, noDenylist } from '../helpers/canned-gh.ts';
import { eventBuilders } from '../helpers/events.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

// A runner that starts nothing: every tool but gh, which cannedGhLogin answers, could not start.
const startsNothing: ExecProcess = async (file) => {
  const output = `${file}: not started in a unit test`;
  return { exitCode: null, stdout: '', stderr: output, output };
};

const startingNothing = {
  exec: cannedGhLogin(startsNothing),
  resolve: (name: string): string => (name === 'gh' ? MADE_UP_GH : `/made-up/bin/${name}`),
  denylist: noDenylist,
  user: () => 'ada',
};

/** A terminal stream that keeps every call made on it, in order, and what it shows after them. */
const recordingStream = (isTTY: boolean) => {
  const ops: string[] = [];
  const writes: string[] = [];
  let shown: string | undefined;
  const stream: TerminalStream = {
    isTTY,
    columns: 100,
    rows: 30,
    on: () => {},
    off: () => {},
    cursorTo: (x) => {
      ops.push(`cursorTo ${x}`);
      return true;
    },
    moveCursor: () => true,
    clearLine: (direction) => {
      ops.push(`clearLine ${direction}`);
      // Left of the cursor, which a line always is at column 0: the whole line.
      if (direction !== 1) shown = undefined;
      return true;
    },
    clearScreenDown: () => true,
    write: (text) => {
      ops.push(`write ${text}`);
      writes.push(text);
      shown = text;
      return true;
    },
  };
  return { stream, ops, writes, shown: () => shown };
};

const COMMANDS = [['status'], ['stuck'], ['replay', '12'], ['cancel', '12']];

describe('foedrum through cliFromCheckout, with the mark on standard error', () => {
  let dirs: TempDir[];
  beforeEach(() => {
    dirs = [];
  });
  afterEach(() => {
    for (const dir of dirs) removeTree(dir.path);
  });

  /** A Brewery with one batch, 12-1, in its store. */
  const brewery = (): string => {
    const dir = makeTempDir('cli-read-mark');
    dirs.push(dir);
    mkdirSync(join(dir.path, '.foedrum'));
    const writer = openSqliteEventStore(join(dir.path, '.foedrum', 'index.db'));
    writer.withTransaction((tx) =>
      tx.append(eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 } })),
    );
    writer.close();
    return dir.path;
  };

  const foedrum = (
    argv: string[],
    terminal: { stream: TerminalStream; env: Record<string, string | undefined> },
  ) => cliFromCheckout(argv, brewery(), { ...startingNothing, mark: terminal });

  /**
   * The same run with the folder of its own Brewery taken out of the output: each run changes or
   * reads a store of its own, and some commands print the folder they looked in.
   */
  const foedrumWithoutFolder = async (
    argv: string[],
    terminal: { stream: TerminalStream; env: Record<string, string | undefined> },
  ) => {
    const folder = brewery();
    const result = await cliFromCheckout(argv, folder, { ...startingNothing, mark: terminal });
    const without = (text: string): string =>
      text.split(folder).join('<folder>').split(folder.replaceAll('\\', '/')).join('<folder>');
    return { ...result, stdout: without(result.stdout), stderr: without(result.stderr) };
  };

  for (const argv of COMMANDS) {
    it(`draws a mark with words on the terminal while foedrum ${argv.join(' ')} reads the store, and clears it`, async () => {
      const { stream, ops, writes, shown } = recordingStream(true);
      const result = await foedrum(argv, { stream, env: { TERM: 'xterm' } });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.ok(writes.length > 0, 'the mark was drawn');
      // A frame, then a few words: not a bare mark.
      assert.match(writes[0] ?? '', /^\S ?[A-Za-z]+ [A-Za-z]+/);
      assert.equal(shown(), undefined, `still on screen: ${ops.join(' | ')}`);
      assert.equal(ops.at(-1), 'clearLine 0');
    });

    it(`prints the same for foedrum ${argv.join(' ')} on a terminal as off one, nothing of the mark in it: regression test`, async () => {
      const tty = recordingStream(true);
      const plain = recordingStream(false);
      const onTerminal = await foedrumWithoutFolder(argv, {
        stream: tty.stream,
        env: { TERM: 'xterm' },
      });
      const offTerminal = await foedrumWithoutFolder(argv, {
        stream: plain.stream,
        env: { TERM: 'xterm' },
      });
      assert.equal(offTerminal.exitCode, 0, offTerminal.stderr);
      assert.deepEqual(onTerminal, offTerminal);
      assert.equal(offTerminal.stderr, '');
    });

    it(`draws nothing off a terminal while foedrum ${argv.join(' ')} reads the store: regression test`, async () => {
      const { stream, ops } = recordingStream(false);
      const result = await foedrum(argv, { stream, env: { TERM: 'xterm' } });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(ops, []);
    });
  }

  it('draws nothing on a terminal that says it is dumb: regression test', async () => {
    const { stream, ops } = recordingStream(true);
    const result = await foedrum(['status'], { stream, env: { TERM: 'dumb' } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(ops, []);
  });

  it('draws nothing where CI is set, on a terminal: regression test', async () => {
    const { stream, ops } = recordingStream(true);
    const result = await foedrum(['status'], { stream, env: { TERM: 'xterm', CI: 'true' } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(ops, []);
  });

  it('draws no mark for a command that does not read the Brewery: regression test', async () => {
    const { stream, ops } = recordingStream(true);
    const result = await foedrum(['--version'], { stream, env: { TERM: 'xterm' } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(ops, []);
  });
});
