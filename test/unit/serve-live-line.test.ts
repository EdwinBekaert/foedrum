// `foedrum serve`'s live line on a terminal, through runServe. serve's shell of
// serve.test.ts over a fake screen and a virtual clock, with a runner whose attempts hang so that a
// batch is driven for as long as the test looks.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { AttemptProgress } from '../../src/engine/supervisor.ts';
import { behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { fakeScreen } from '../helpers/fake-screen.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { virtualTimeline } from '../helpers/virtual-timeline.ts';

const SPINNER = ['|', '/', '-', '\\'];

/** A time as the lines say it: whole seconds, and minutes from one. */
const TIME = String.raw`(?:\d+h \d+m|(?:\d+m )?\d+s)`;

/** What the runner reports of the attempt of each batch: the two differ, so a part is told by its tool. */
const progressOf = (batchId: string): AttemptProgress =>
  batchId === '12-1'
    ? {
        lastProgressAt: t0,
        turnsWithoutProgress: 0,
        turn: 14,
        lastTool: { name: 'Edit', word: 'src/schemas/primitives.ts' },
      }
    : {
        lastProgressAt: t0,
        turnsWithoutProgress: 0,
        turn: 9,
        lastTool: { name: 'Grep', word: 'src/engine/driver.ts' },
      };

/**
 * The part of the live line that one batch of the Cellar draws: its Brewery number leads it, then
 * its recipe (#1970), and a batch with no attempt ended has no issue, pull request or total to show
 * (#1908).
 */
const partOf = (number: number, turn: number, tool: string): RegExp =>
  new RegExp(`^#${number}  stout  brew #1  ${TIME} turn ${turn} ${tool}$`);
const EDIT_PART = partOf(12, 14, String.raw`Edit src/schemas/primitives\.ts`);
const GREP_PART = partOf(13, 9, String.raw`Grep src/engine/driver\.ts`);

/** The lines of a frame that tell a batch: its mark and a space, then `#<n>  …`. */
const batchLines = (frame: readonly string[]): string[] =>
  frame.filter((line) => /^\S #\d+ {2}/.test(line));

describe('runServe', () => {
  const f = serveFixture();

  describe('with a live line on a terminal (ADR 0427)', () => {
    interface Served {
      /** How many seconds of the virtual clock serve runs before it is stopped. */
      seconds?: number;
      columns?: number;
      /** The terminal's height in rows; unknown by default. */
      rows?: number;
      /** Whether standard output is a terminal; it is by default. */
      terminal?: boolean;
      /** How many batches are ordered: the fixture's one by default; none, or the ones beside it. */
      batches?: 0 | 1 | 2 | 3;
      /** Whether the attempts hang, so that the batches are driven all along; they do by default. */
      hang?: boolean;
    }

    /** Serves with a terminal and a virtual clock; the attempts of the batches report `progressOf`. */
    const served = async ({
      seconds = 30,
      columns = 120,
      rows,
      terminal = true,
      batches = 1,
      hang = true,
    }: Served = {}) => {
      if (batches === 0) f.store = { ...openSqliteEventStore(':memory:'), close: () => {} };
      for (const issue of [13, 14].slice(0, Math.max(0, batches - 1))) {
        const log = createCommandLog({ store: f.store, recipes: f.setup.recipes });
        log.issue({ kind: 'order', batchId: `${issue}-1`, order: { issue } }, t0);
        log.issue(
          {
            kind: 'route',
            batchId: `${issue}-1`,
            recipe: 'stout',
            reason: 'label',
            source: 'label',
          },
          t0,
        );
      }
      const screen = fakeScreen(columns, undefined, rows);
      const timeline = virtualTimeline(t0, seconds * 1000);
      const runner = fakeBrewerRunner(({ ref }) => behave.hang(progressOf(ref.batchId)));
      const shell = f.shell({
        clock: timeline.clock,
        wait: timeline.wait,
        signal: timeline.controller.signal,
        out: (line) => {
          f.lines.push(line);
          screen.print(line);
        },
        ...(terminal ? { liveLines: screen.liveLines } : {}),
        ...(hang ? { runner: () => runner } : {}),
      });
      const code = await runServe(f.setup, shell);
      return { code, screen, started: runner.started };
    };

    it("draws the batch it drives: the mark, the batch's number, then its attempt with the turn and the last tool, and no brewed time (#1908)", async () => {
      const { code, screen } = await served({ batches: 1 });
      assert.equal(code, 0, f.lines.join('\n'));
      const drawn = screen.rewrites().filter((line) => EDIT_PART.test(line.slice(2)));
      assert.ok(drawn.length > 0, screen.rewrites().join('\n'));
      for (const line of drawn) assert.match(line, /^[|/\\-] #12 {2}stout {2}brew #1 {2}/);
      for (const line of screen.rewrites()) assert.ok(!line.includes('brewed'), line);
    });

    it('draws one line for each batch it drives, one under the other (#1667)', async () => {
      const { code, screen, started } = await served({ batches: 2, columns: 160 });
      assert.equal(code, 0, f.lines.join('\n'));
      // Both batches are driven at once: the lines have two batches to draw.
      assert.deepStrictEqual(started.map(({ ref }) => ref.batchId).sort(), ['12-1', '13-1']);
      const both = screen.frames().filter((frame) => {
        const lines = batchLines(frame).map((line) => line.slice(2));
        return (
          frame.length === 2 &&
          lines.some((line) => EDIT_PART.test(line)) &&
          lines.some((line) => GREP_PART.test(line))
        );
      });
      assert.ok(both.length > 0, screen.rewrites().join('\n'));
      // Never both on one line, as one live line joined them before.
      for (const line of screen.rewrites()) assert.ok(!line.includes(' ; '), line);
    });

    it('draws a frame of three batches as three lines', async () => {
      const { code, screen } = await served({ batches: 3, columns: 160 });
      assert.equal(code, 0, f.lines.join('\n'));
      const three = screen.frames().filter((frame) => batchLines(frame).length === 3);
      assert.ok(three.length > 0, screen.rewrites().join('\n'));
      for (const frame of three) {
        assert.equal(frame.length, 3, frame.join('\n'));
        assert.deepStrictEqual(
          batchLines(frame)
            .map((line) => line.slice(2, 5))
            .sort(),
          ['#12', '#13', '#14'],
        );
      }
    });

    it("fits every line to the terminal's width less one on its own: a line that fits keeps its last words while another drops its own", async () => {
      // The Edit line is 65 characters from 10 s on, the Grep line 59, each with its recipe cell
      // (#1970): the first drops its tool, the second stays whole.
      const { screen } = await served({ batches: 2, columns: 63, seconds: 30 });
      const lines = screen.rewrites();
      assert.ok(lines.length > 0, 'a live line is drawn');
      for (const line of lines) assert.ok(line.length <= 62, `${line.length}: ${line}`);
      const droppedBesideWhole = screen.frames().filter((frame) => {
        const shown = batchLines(frame).map((line) => line.slice(2));
        return (
          shown.length === 2 &&
          shown.some((line) => /^#12 {2}stout {2}brew #1 {2}\S+ turn 14$/.test(line)) &&
          shown.some((line) => GREP_PART.test(line))
        );
      });
      assert.ok(droppedBesideWhole.length > 0, screen.rewrites().join('\n'));
    });

    it("fits every line to the terminal's width less one, and keeps both lines whole while they fit", async () => {
      const { screen } = await served({ batches: 2, columns: 80 });
      const lines = screen.rewrites();
      assert.ok(lines.length > 0, 'a live line is drawn');
      for (const line of lines) assert.ok(line.length <= 79, `${line.length}: ${line}`);
      assert.ok(
        screen
          .frames()
          .some(
            (frame) =>
              frame.some((line) => EDIT_PART.test(line.slice(2))) &&
              frame.some((line) => GREP_PART.test(line.slice(2))),
          ),
        lines.join('\n'),
      );
    });

    it('drops the last parts of each line that does not fit, its tool first (#1908)', async () => {
      const { screen } = await served({ batches: 2, columns: 40 });
      const lines = screen.rewrites().filter((line) => line.includes('brew #1'));
      assert.ok(lines.length > 0, screen.rewrites().join('\n'));
      for (const line of lines) {
        assert.ok(line.length <= 39, line);
        assert.match(line, /^[|/\\-] #1[23] {2}stout {2}brew #1 {2}\S+ turn \d+$/);
      }
    });

    it('ends the lines with how many more batches there are when they are more than the terminal has rows for (#1667)', async () => {
      // A terminal of 3 rows: two lines, the last row stays free.
      const { code, screen } = await served({ batches: 3, rows: 3, columns: 160 });
      assert.equal(code, 0, f.lines.join('\n'));
      const counted = screen
        .frames()
        .filter((frame) => frame.some((line) => line.includes('more')));
      assert.ok(counted.length > 0, screen.rewrites().join('\n'));
      for (const frame of counted) {
        assert.equal(frame.length, 2, frame.join('\n'));
        assert.match(frame[0] ?? '', /^[|/\\-] #1[234] {2}\S/);
        assert.match(frame[1] ?? '', /^[|/\\-] and 2 more batches$/);
      }
      assert.ok(
        screen.frames().every((frame) => frame.length <= 2),
        screen.rewrites().join('\n'),
      );
    });

    it('draws every batch when the lines are as many as the rows less one (#1667)', async () => {
      const { code, screen } = await served({ batches: 3, rows: 4, columns: 160 });
      assert.equal(code, 0, f.lines.join('\n'));
      assert.ok(
        screen.frames().some((frame) => batchLines(frame).length === 3),
        screen.rewrites().join('\n'),
      );
      assert.deepStrictEqual(
        screen.rewrites().filter((line) => line.includes('more batches')),
        [],
      );
    });

    it('redraws the lines in place: nothing clears them but a lasting line printed over them (#1667)', async () => {
      const { screen } = await served({ batches: 2, seconds: 30 });
      assert.ok(screen.frames().length > 20, `${screen.frames().length} frames`);
      screen.events.forEach((event, at) => {
        if (event === 'clear') {
          assert.ok(
            screen.events[at + 1]?.startsWith('out: '),
            `a clear before ${screen.events[at + 1]}`,
          );
        }
      });
    });

    it('redraws about each second, though a tick comes each 5 s: the times in the line move', async () => {
      const { screen } = await served({ seconds: 30 });
      const words = new Set(
        screen
          .rewrites()
          .filter((line) => line.includes('brew #1'))
          // Without the mark, which turns on its own timer.
          .map((line) => line.slice(1)),
      );
      assert.ok(words.size >= 20, `${words.size} different lines in 30 s`);
    });

    it('turns the mark on a timer of its own, through every frame of the terminal', async () => {
      const { screen } = await served({ seconds: 10 });
      const shown = new Set(screen.rewrites().map((line) => line[0]));
      assert.deepStrictEqual([...shown].sort(), [...SPINNER].sort());
    });

    it('shows the one mark in the first column of every line of a frame (#1667)', async () => {
      const { screen } = await served({ batches: 2, seconds: 10 });
      const two = screen.frames().filter((frame) => frame.length === 2);
      assert.ok(two.length > 0, screen.rewrites().join('\n'));
      for (const frame of two) assert.equal(frame[0]?.[0], frame[1]?.[0], frame.join('\n'));
      assert.deepStrictEqual(
        [...new Set(two.map((frame) => frame[0]?.[0]))].sort(),
        [...SPINNER].sort(),
      );
    });

    it('shows that it waits for work while it has no batch to drive', async () => {
      const { code, screen } = await served({ batches: 0, seconds: 30 });
      assert.equal(code, 0, f.lines.join('\n'));
      const last = screen.rewrites().at(-1);
      assert.match(last ?? '', /^[|/\\-] waiting for work\b/);
    });

    it('shows that it waits for work again once the batch it drove is done', async () => {
      const { code, screen } = await served({ hang: false, seconds: 60 });
      assert.equal(code, 0, f.lines.join('\n'));
      assert.match(screen.rewrites().at(-1) ?? '', /^[|/\\-] waiting for work\b/);
    });

    it('prints each lasting line over a cleared live line, and clears the live line when it stops', async () => {
      const { code, screen } = await served({ batches: 2 });
      assert.equal(code, 0, f.lines.join('\n'));
      assert.deepStrictEqual(screen.printedOver, []);
      // A line printed while a live line had been drawn before: the check is not about an empty run.
      const over = screen.events.findIndex(
        (event, at) =>
          event.startsWith('out: ') &&
          screen.events.slice(0, at).some((earlier) => earlier.startsWith('rewrite: ')),
      );
      assert.ok(over > 0, screen.events.join('\n'));
      assert.equal(screen.events[over - 1], 'clear');
      assert.equal(f.lines.at(-1), 'foedrum serve: stopped');
      assert.equal(screen.drawn(), undefined);
      assert.equal(screen.events.at(-1), 'out: foedrum serve: stopped');
    });

    it('prints no still-running line while its live line moves, however long it is quiet', async () => {
      const { code, screen } = await served({ seconds: 180 });
      assert.equal(code, 0, f.lines.join('\n'));
      assert.ok(screen.rewrites().length > 0, 'a live line is drawn');
      assert.deepStrictEqual(
        f.lines.filter((line) => line.includes('still running')),
        [],
      );
    });

    it('still prints its still-running line each 60 s of quiet where it draws no live line: regression test', async () => {
      const { code, screen } = await served({ seconds: 180, terminal: false });
      assert.equal(code, 0, f.lines.join('\n'));
      assert.deepStrictEqual(screen.rewrites(), []);
      const alive = f.lines.filter(
        (line) => line === 'foedrum serve: still running for Acme/Brewery',
      );
      assert.ok(alive.length >= 2, f.lines.join('\n'));
    });
  });
});
