// The moving mark of a command that reads the Brewery's store (waitMark): a fake screen, and a
// virtual clock and timers that only a slow call moves. No wall clock, no process.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ASCII_MARKS, BRAILLE_MARKS } from '../../src/cli/live-terminal.ts';
import { waitMark } from '../../src/cli/wait-mark.ts';
import { fakeScreen } from '../helpers/fake-screen.ts';
import { virtualTimeline } from '../helpers/virtual-timeline.ts';

const START = new Date('2026-12-09T10:00:00.000Z');
const WORDS = 'reading the Brewery…';

/** A mark over a fake screen of `columns` columns showing `marks`, with the waits it asked for. */
const marked = (columns = 80, marks: readonly string[] = ASCII_MARKS) => {
  const screen = fakeScreen(columns, marks);
  const timeline = virtualTimeline(START, 600_000);
  const waits: number[] = [];
  const mark = waitMark({
    terminal: screen.terminal,
    clock: timeline.clock,
    wait: (ms, signal) => {
      waits.push(ms);
      return timeline.wait(ms, signal);
    },
    signal: new AbortController().signal,
  });
  return { mark, screen, timeline, waits };
};

/** The turns of the event loop a timer that was cancelled would still need. */
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 5; turn++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
};

describe('waitMark', () => {
  it('has the words and the first frame on screen before the call has done anything', async () => {
    const { mark, screen } = marked();
    let first: string | undefined;
    await mark(WORDS, async () => {
      first = screen.drawn();
    });
    assert.ok(first !== undefined, 'a line was on screen');
    assert.equal(first.charAt(0), ASCII_MARKS[0]);
    assert.match(first, /reading the Brewery/);
  });

  it('turns the mark through its frames in order while a slow call runs', async () => {
    const { mark, screen, timeline } = marked();
    await mark(WORDS, () => timeline.lag(10_000));
    const frames = screen.rewrites().map((drawn) => drawn.charAt(0));
    const turns = frames.filter((frame, n) => n > 0 && frame !== frames[n - 1]);
    assert.ok(turns.length >= 6, `${turns.length} turns in 10 s`);
    frames.forEach((frame, n) => {
      const before = frames[n - 1];
      if (before === undefined || before === frame) return;
      const next = ASCII_MARKS[(ASCII_MARKS.indexOf(before) + 1) % ASCII_MARKS.length];
      assert.equal(frame, next, `after ${before}`);
    });
  });

  it('draws the frames of the terminal it is given', async () => {
    const { mark, screen, timeline } = marked(80, BRAILLE_MARKS);
    await mark(WORDS, () => timeline.lag(3_000));
    const drawn = screen.rewrites();
    assert.ok(drawn.length > 1, `${drawn.length} lines drawn`);
    for (const line of drawn) assert.ok(BRAILLE_MARKS.includes(line.charAt(0)), line);
  });

  it('says the same words on every frame', async () => {
    const { mark, screen, timeline } = marked();
    await mark(WORDS, () => timeline.lag(5_000));
    const drawn = screen.rewrites();
    assert.ok(drawn.length > 1, `${drawn.length} lines drawn`);
    for (const line of drawn) assert.match(line.slice(1), /^ reading the Brewery(?:\.\.\.|…)?$/);
  });

  it('cuts the words to the terminal, one column short of its width', async () => {
    const { mark, screen, timeline } = marked(20);
    await mark('reading the Brewery of the maintainer, all of it', () => timeline.lag(2_000));
    const drawn = screen.rewrites();
    assert.ok(drawn.length > 0, 'a line was drawn');
    for (const line of drawn) assert.ok(line.length <= 19, `${line.length} columns: ${line}`);
  });

  it('clears the mark before it returns the call’s answer', async () => {
    const { mark, screen, timeline } = marked();
    const answer = await mark(WORDS, async () => {
      await timeline.lag(2_000);
      return { events: 3 };
    });
    assert.deepEqual(answer, { events: 3 });
    assert.equal(screen.drawn(), undefined);
    assert.equal(screen.events.at(-1), 'clear');
  });

  it('draws nothing more after the call, and leaves no timer running', async () => {
    const { mark, screen, timeline, waits } = marked();
    await mark(WORDS, () => timeline.lag(3_000));
    assert.ok(screen.rewrites().length > 0, 'a line was drawn while the call ran');
    assert.ok(waits.length > 0, 'a timer was asked for while the call ran');
    const events = screen.events.length;
    const asked = waits.length;
    await settle();
    assert.equal(screen.events.length, events);
    assert.equal(waits.length, asked);
  });

  it('clears the mark and rethrows the call’s own error when the call fails', async () => {
    const { mark, screen } = marked();
    const boom = new Error('the store could not be read');
    await assert.rejects(
      mark(WORDS, async () => {
        throw boom;
      }),
      (error) => error === boom,
    );
    assert.equal(screen.drawn(), undefined);
    assert.equal(screen.events.at(-1), 'clear');
    const events = screen.events.length;
    await settle();
    assert.equal(screen.events.length, events);
  });

  it('draws one mark for each call, and clears each before the next begins', async () => {
    const { mark, screen, timeline } = marked();
    await mark(WORDS, () => timeline.lag(2_000));
    const first = screen.events.length;
    await mark('writing the Brewery…', () => timeline.lag(2_000));
    const second = screen.events.slice(first);
    assert.ok(
      second.some((event) => event.startsWith('rewrite: ') && event.includes('writing the')),
      second.join('\n'),
    );
    assert.equal(screen.drawn(), undefined);
    assert.equal(screen.events.at(-1), 'clear');
  });

  it('draws nothing and asks for no wait without a terminal, and returns the call’s answer', async () => {
    const timeline = virtualTimeline(START, 600_000);
    const waits: number[] = [];
    const mark = waitMark({
      terminal: undefined,
      clock: timeline.clock,
      wait: (ms, signal) => {
        waits.push(ms);
        return timeline.wait(ms, signal);
      },
      signal: new AbortController().signal,
    });
    let ran = 0;
    const answer = await mark(WORDS, async () => {
      ran++;
      await timeline.lag(3_000);
      return 'folded';
    });
    await settle();
    assert.deepEqual({ answer, ran, waits }, { answer: 'folded', ran: 1, waits: [] });
  });
});
