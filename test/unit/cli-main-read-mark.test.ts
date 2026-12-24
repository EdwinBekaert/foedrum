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
import type { Event } from '../../src/schemas/events.ts';
import { cannedGhLogin, MADE_UP_GH, noDenylist } from '../helpers/canned-gh.ts';
import { eventBuilders } from '../helpers/events.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';
import { ttyStream } from '../helpers/tty-stream.ts';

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
  env: {},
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

  it('listens for a stop signal while the mark is on screen, so Ctrl+C can take it off, and no longer after', async () => {
    const { stream } = recordingStream(true);
    const before = process.listenerCount('SIGINT');
    let during = -1;
    const watching: TerminalStream = {
      ...stream,
      write: (text) => {
        during = process.listenerCount('SIGINT');
        return stream.write(text);
      },
    };
    const result = await foedrum(['status'], { stream: watching, env: { TERM: 'xterm' } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(
      { during, after: process.listenerCount('SIGINT') },
      { during: before + 1, after: before },
    );
  });

  it('draws the mark while foedrum resume reads the store, and clears it before its answer', async () => {
    const { stream, ops, writes, shown } = recordingStream(true);
    const result = await foedrum(['resume', '12'], { stream, env: { TERM: 'xterm' } });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /is ordered: no step of it has run yet/);
    assert.match(writes[0] ?? '', /^\S ?[A-Za-z]+ [A-Za-z]+/);
    assert.equal(shown(), undefined, `still on screen: ${ops.join(' | ')}`);
  });
});

describe('foedrum status --watch through cliFromCheckout, with the mark on standard error', () => {
  let dir: TempDir;
  beforeEach(() => {
    dir = makeTempDir('cli-watch-mark');
    mkdirSync(join(dir.path, '.foedrum'));
  });
  afterEach(() => removeTree(dir.path));

  /** A store of `events`. */
  const stored = (events: Event[]): void => {
    const writer = openSqliteEventStore(join(dir.path, '.foedrum', 'index.db'));
    writer.withTransaction((tx) => {
      for (const event of events) tx.append(event);
    });
    writer.close();
  };

  /** What the mark and the board each wrote, in the order they wrote it, until the board says `stopsAt`. */
  const watched = async (stopsAt: RegExp) => {
    const order: string[] = [];
    const mark = ttyStream((text) => order.push(`mark: ${text}`));
    const board = ttyStream((text) => {
      order.push(`board: ${text}`);
      if (stopsAt.test(text)) process.emit('SIGBREAK', 'SIGBREAK');
    });
    const result = await cliFromCheckout(['status', '--watch'], dir.path, {
      ...startingNothing,
      board: { stream: board.stream, env: { TERM: 'xterm' } },
      mark: { stream: mark.stream, env: { TERM: 'xterm' } },
    });
    return { order, result };
  };

  it('draws the mark before the first board, which comes after the store is read', async () => {
    stored([eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 } })]);
    const { order, result } = await watched(/#12/);
    assert.deepEqual(result, { exitCode: 0, stdout: '', stderr: '' });
    const firstMark = order.findIndex((line) => line.startsWith('mark: ') && /Brewery/.test(line));
    const firstBoard = order.findIndex((line) => line.startsWith('board: '));
    assert.ok(firstMark >= 0, `no mark: ${order.join(' | ')}`);
    assert.ok(firstMark < firstBoard, order.join(' | '));
  });

  it('draws no mark in a Brewery without a store, and creates none', async () => {
    const { order, result } = await watched(/No live batches/);
    assert.equal(result.exitCode, 0);
    assert.deepEqual(
      order.filter((line) => line.startsWith('mark: ')),
      [],
    );
  });

  it('ends no watch on a log the fold refuses: the board says so and tries again', async () => {
    // The fold refuses it: an attempt that was never scheduled starts.
    stored([
      eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 } }),
      eventBuilders['step.started']({ batchId: '11-1', stepId: 'plan' }),
    ]);
    const { order, result } = await watched(/could not read the store: Invalid event log/);
    assert.deepEqual(result, { exitCode: 0, stdout: '', stderr: '' });
    assert.ok(
      order.some((line) => line.startsWith('mark: ')),
      'the read was marked',
    );
    assert.ok(order.some((line) => /could not read the store: Invalid event log/.test(line)));
  });
});
