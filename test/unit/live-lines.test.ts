// The live lines `foedrum serve` keeps at the bottom of its terminal (#1667, amending ADR 0427):
// one line for each batch it drives, redrawn in place as the status board is, a lasting line over
// them, and how many batches more than the terminal's height. `createLiveLines` over a fake screen:
// no terminal is touched and no timer runs.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createLiveLines, type LiveBatch } from '../../src/cli/live-line.ts';
import type { AttemptProgress } from '../../src/engine/supervisor.ts';
import { aborted, fakeScreen } from '../helpers/fake-screen.ts';
import { t0 } from '../helpers/serve-fixture.ts';

const BRAILLE = [...'⣾⣽⣻⢿⡿⣟⣯⣷'];

/** A batch brewed for 5 s, with each of `labels` running as its attempt `1`. */
const batch = (
  number: number,
  labels: readonly string[] = ['brew #1'],
  progress?: AttemptProgress,
): LiveBatch => ({
  number: `#${number}`,
  brewedMs: () => 5000,
  running: labels.map((label) => ({
    label,
    ref: { batchId: `${number}-1`, stepId: label.slice(0, label.indexOf(' ')), attempt: 1 },
  })),
  progressOf: () => progress,
});

interface Drawn {
  columns?: number;
  rows?: number;
  marks?: readonly string[];
  lead?: string;
}

/** The live lines of `held` on a fake screen, drawn once by a pause of a second. */
const lines = async (
  held: readonly LiveBatch[],
  { columns = 200, rows, marks, lead }: Drawn = {},
) => {
  const screen = fakeScreen(columns, marks, rows);
  const line = createLiveLines({
    terminal: screen.liveLines,
    signal: new AbortController().signal,
    clock: () => t0,
    wait: async () => {},
    batches: () => [...held],
    lead: () => lead,
  });
  await line.pause(1000);
  return { screen, line };
};

describe('createLiveLines: one line for each batch (#1667)', () => {
  it('draws a line for each batch, in the order it holds them, each led by the mark, its number and its brewed time', async () => {
    const { screen } = await lines([batch(12), batch(13)]);
    assert.deepStrictEqual(screen.frames(), [
      ['| #12 brewed 5s / brew #1 / 0s', '| #13 brewed 5s / brew #1 / 0s'],
    ]);
  });

  it('keeps the attempts of one batch on its line, side by side', async () => {
    const { screen } = await lines([batch(12, ['brew #1', 'taste #1']), batch(13)]);
    assert.deepStrictEqual(screen.frames(), [
      ['| #12 brewed 5s / brew #1 / 0s ; taste #1 / 0s', '| #13 brewed 5s / brew #1 / 0s'],
    ]);
  });

  it('shows a line with the turn and the last tool of its attempt, as brew does', async () => {
    const progress: AttemptProgress = {
      lastProgressAt: t0,
      turnsWithoutProgress: 0,
      turn: 14,
      lastTool: { name: 'Edit', word: 'src/a.ts' },
    };
    const { screen } = await lines([batch(12, ['brew #1'], progress), batch(13)]);
    assert.deepStrictEqual(screen.frames()[0], [
      '| #12 brewed 5s / brew #1 / 0s / turn 14 / Edit src/a.ts',
      '| #13 brewed 5s / brew #1 / 0s',
    ]);
  });

  it('says that a batch between two steps is, on its own line', async () => {
    const { screen } = await lines([batch(12, []), batch(13)]);
    assert.deepStrictEqual(screen.frames()[0], [
      '| #12 brewed 5s / between steps',
      '| #13 brewed 5s / brew #1 / 0s',
    ]);
  });

  it('says what the driver does on the line of each batch, in place of its attempts', async () => {
    const { screen, line } = await lines([batch(12), batch(13)]);
    line.doing('writing the status comment');
    assert.deepStrictEqual(screen.frames().at(-1), [
      '| #12 brewed 5s / writing the status comment',
      '| #13 brewed 5s / writing the status comment',
    ]);
  });

  it('counts an attempt from when it was first seen, by its batch: two batches that share a label do not share a start', async () => {
    const screen = fakeScreen(200);
    let now = t0.getTime();
    const held: LiveBatch[] = [batch(12)];
    const line = createLiveLines({
      terminal: screen.liveLines,
      signal: new AbortController().signal,
      clock: () => new Date(now),
      wait: async () => {},
      batches: () => held,
    });
    await line.pause(1000);
    held.push(batch(13));
    now += 100_000;
    await line.pause(1000);
    assert.deepStrictEqual(screen.frames().at(-1), [
      '| #12 brewed 5s / brew #1 / 1m 40s',
      '| #13 brewed 5s / brew #1 / 0s',
    ]);
  });

  it('draws one line that it waits for work while it drives no batch', async () => {
    const { screen } = await lines([]);
    assert.deepStrictEqual(screen.frames(), [['| waiting for work']]);
  });
});

describe('createLiveLines: what the Brewery winding down leads with', () => {
  it('is a line of its own above the lines of the batches', async () => {
    const { screen } = await lines([batch(12), batch(13)], { lead: 'winding down: 2 batches' });
    assert.deepStrictEqual(screen.frames(), [
      [
        '| winding down: 2 batches',
        '| #12 brewed 5s / brew #1 / 0s',
        '| #13 brewed 5s / brew #1 / 0s',
      ],
    ]);
  });

  it('leads the one line that waits for work while no batch is driven', async () => {
    const { screen } = await lines([], { lead: 'winding down: 0 batches' });
    assert.deepStrictEqual(screen.frames(), [['| winding down: 0 batches ; waiting for work']]);
  });
});

describe('createLiveLines: each line is fitted to the width on its own', () => {
  const long: AttemptProgress = {
    lastProgressAt: t0,
    turnsWithoutProgress: 0,
    turn: 14,
    lastTool: { name: 'Edit', word: 'src/schemas/primitives.ts' },
  };

  it('cuts a line from its end at the width less one, and leaves a shorter line of the same frame whole', async () => {
    const { screen } = await lines([batch(12, ['brew #1'], long), batch(13)], { columns: 50 });
    const [first, second] = screen.frames()[0] ?? [];
    const whole = '| #12 brewed 5s / brew #1 / 0s / turn 14 / Edit src/schemas/primitives.ts';
    assert.equal(first, whole.slice(0, 49));
    assert.equal(second, '| #13 brewed 5s / brew #1 / 0s');
  });

  it('keeps the last part of a line that fits, though another line must be cut', async () => {
    const { screen } = await lines(
      [
        batch(12, ['brew #1'], long),
        batch(13, ['brew #1'], { ...long, lastTool: { name: 'Grep' } }),
      ],
      {
        columns: 60,
      },
    );
    const [first, second] = screen.frames()[0] ?? [];
    assert.equal(first?.length, 59);
    assert.ok(first?.startsWith('| #12 brewed 5s / brew #1 / 0s / turn 14 / Edit'), first);
    assert.equal(second, '| #13 brewed 5s / brew #1 / 0s / turn 14 / Grep');
  });

  it('writes a character outside ASCII in the line that has it as an escape, as the live line does', async () => {
    const tool: AttemptProgress = {
      lastProgressAt: t0,
      turnsWithoutProgress: 0,
      lastTool: { name: 'Café' },
    };
    const { screen } = await lines([batch(12, ['brew #1'], tool), batch(13)]);
    const [first, second] = screen.frames()[0] ?? [];
    assert.equal(first, '| #12 brewed 5s / brew #1 / 0s / Caf\\u00e9');
    assert.equal(second, '| #13 brewed 5s / brew #1 / 0s');
  });

  it('leaves one more column free of every line where the mark is braille, which can take two', async () => {
    const { screen } = await lines([batch(12, ['brew #1'], long), batch(13, ['brew #1'], long)], {
      columns: 40,
      marks: BRAILLE,
    });
    for (const line of screen.frames()[0] ?? []) assert.equal(line.length, 38, line);
  });

  it('cuts to the width of the terminal now, as it is resized', async () => {
    const screen = fakeScreen(200);
    const controller = new AbortController();
    const line = createLiveLines({
      terminal: screen.liveLines,
      signal: controller.signal,
      clock: () => t0,
      wait: (_ms, signal) => aborted(signal),
      batches: () => [batch(12, ['brew #1'], long), batch(13)],
    });
    line.start();
    await line.lively(undefined, async () => {});
    screen.resize(30);
    const [first, second] = screen.frames().at(-1) ?? [];
    controller.abort();
    await line.stop();
    assert.equal(first?.length, 29, first);
    assert.equal(second?.length, 29, second);
  });
});

describe('createLiveLines: more batches than the terminal has lines for', () => {
  const five = [batch(12), batch(13), batch(14), batch(15), batch(16)];

  it('ends the lines with how many more batches there are, and leaves the last row of the terminal free', async () => {
    // A terminal of 3 rows: two lines, of which the last is the count.
    const { screen } = await lines(five, { rows: 3 });
    assert.deepStrictEqual(screen.frames(), [
      ['| #12 brewed 5s / brew #1 / 0s', '| and 4 more batches'],
    ]);
  });

  it('shows every batch when its lines are as many as the rows less one', async () => {
    const { screen } = await lines([batch(12), batch(13), batch(14)], { rows: 4 });
    assert.deepStrictEqual(screen.frames()[0], [
      '| #12 brewed 5s / brew #1 / 0s',
      '| #13 brewed 5s / brew #1 / 0s',
      '| #14 brewed 5s / brew #1 / 0s',
    ]);
  });

  it('turns the last line into the count when the batches are one more than the rows less one', async () => {
    const { screen } = await lines([batch(12), batch(13), batch(14)], { rows: 3 });
    assert.deepStrictEqual(screen.frames()[0], [
      '| #12 brewed 5s / brew #1 / 0s',
      '| and 2 more batches',
    ]);
  });

  it('shows every batch while the height of the terminal is not known', async () => {
    const { screen } = await lines(five);
    assert.equal(screen.frames()[0]?.length, 5);
    assert.ok(!screen.rewrites().some((line) => line.includes('more batches')));
  });

  it('fits the count line to the width like every other', async () => {
    const { screen } = await lines(five, { rows: 3, columns: 12 });
    assert.deepStrictEqual(screen.frames()[0], ['| #12 brewe', '| and 4 mor']);
  });

  it('counts again when the terminal is resized to another height', async () => {
    const screen = fakeScreen(200, undefined, 10);
    const controller = new AbortController();
    const line = createLiveLines({
      terminal: screen.liveLines,
      signal: controller.signal,
      clock: () => t0,
      wait: (_ms, signal) => aborted(signal),
      batches: () => five,
    });
    line.start();
    await line.lively(undefined, async () => {});
    screen.resize(200, 4);
    const last = screen.frames().at(-1);
    controller.abort();
    await line.stop();
    assert.deepStrictEqual(last, [
      '| #12 brewed 5s / brew #1 / 0s',
      '| #13 brewed 5s / brew #1 / 0s',
      '| and 3 more batches',
    ]);
  });
});

describe('createLiveLines: the redraw and the lasting lines over it', () => {
  it('redraws the lines in place: each frame is one redraw, and nothing clears the lines between two', async () => {
    const screen = fakeScreen(200);
    const line = createLiveLines({
      terminal: screen.liveLines,
      signal: new AbortController().signal,
      clock: () => t0,
      wait: async () => {},
      batches: () => [batch(12), batch(13)],
    });
    await line.pause(3000);
    assert.equal(screen.frames().length, 3);
    assert.ok(!screen.events.includes('clear'), screen.events.join('\n'));
  });

  it('prints a lasting line over the lines: clears them, prints, and draws them all again', async () => {
    const { screen, line } = await lines([batch(12), batch(13)]);
    line.over(() => screen.print('foedrum serve: #14 opened pull request #3'));
    assert.deepStrictEqual(screen.events, [
      'rewrite: | #12 brewed 5s / brew #1 / 0s',
      'rewrite: | #13 brewed 5s / brew #1 / 0s',
      'clear',
      'out: foedrum serve: #14 opened pull request #3',
      'rewrite: | #12 brewed 5s / brew #1 / 0s',
      'rewrite: | #13 brewed 5s / brew #1 / 0s',
    ]);
    assert.deepStrictEqual(screen.printedOver, []);
  });

  it('prints a lasting line alone while no lines are on screen', async () => {
    const screen = fakeScreen(200);
    const line = createLiveLines({
      terminal: screen.liveLines,
      signal: new AbortController().signal,
      clock: () => t0,
      wait: async () => {},
      batches: () => [batch(12)],
    });
    line.over(() => screen.print('foedrum serve: stopped'));
    assert.deepStrictEqual(screen.events, ['out: foedrum serve: stopped']);
  });

  it('takes every line off the screen when it stops', async () => {
    const screen = fakeScreen(200);
    const controller = new AbortController();
    const line = createLiveLines({
      terminal: screen.liveLines,
      signal: controller.signal,
      clock: () => t0,
      wait: (_ms, signal) => aborted(signal),
      batches: () => [batch(12), batch(13)],
    });
    line.start();
    await line.lively(undefined, async () => {});
    assert.notEqual(screen.drawn(), undefined);
    controller.abort();
    await line.stop();
    assert.equal(screen.drawn(), undefined);
    assert.equal(screen.events.at(-1), 'clear');
  });

  it('turns the one mark of every line through the frames of the terminal on a timer of its own', async () => {
    const screen = fakeScreen(200);
    const line = createLiveLines({
      terminal: screen.liveLines,
      signal: new AbortController().signal,
      clock: () => t0,
      wait: async () => {},
      batches: () => [batch(12), batch(13)],
    });
    line.start();
    // The mark's timer begins each beat with a turn of the event loop: hold a call open for a few.
    await line.lively(undefined, async () => {
      for (let each = 0; each < 12; each++) await new Promise<void>((done) => setImmediate(done));
    });
    await line.stop();
    const marked = screen.frames().filter((frame) => frame.length === 2);
    assert.ok(marked.length >= 4, `${marked.length} frames of two lines`);
    for (const frame of marked) assert.equal(frame[0]?.[0], frame[1]?.[0], frame.join('\n'));
    assert.deepStrictEqual([...new Set(marked.map((frame) => frame[0]?.[0]))].sort(), [
      '-',
      '/',
      '\\',
      '|',
    ]);
  });
});

describe('createLiveLines: with no terminal', () => {
  it('draws nothing, and every call still does its work', async () => {
    const line = createLiveLines({
      terminal: undefined,
      signal: new AbortController().signal,
      clock: () => t0,
      wait: async () => {},
      batches: () => [batch(12)],
    });
    line.start();
    line.doing('writing the status comment');
    assert.equal(await line.lively('applying a thing', async () => 7), 7);
    await line.pause(2000);
    let printed = 0;
    line.over(() => {
      printed++;
    });
    await line.stop();
    assert.equal(printed, 1);
  });
});
