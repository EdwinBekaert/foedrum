// A batch that keeps failing is given after an hour, and Stuck-worthy when its readings hide its
// deadline (ADR 0335). The clock is the `now` each call is given, driven by hand: no timer, no wait
// (ADR 0021, ADR 0070).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createFailingBatches, type FailingBatches } from '../../src/engine/failing-batches.ts';
import type { FailingPass } from '../../src/schemas/events.ts';

const minute = 60_000;
const hour = 3_600_000;
const t0 = new Date('2026-10-15T12:00:00.000Z');
const after = (ms: number): Date => new Date(t0.getTime() + ms);
const unmarked = (): boolean => false;
const marked = (): boolean => true;

type Note = (batchId: string, pass: FailingPass, summary: string, reading: boolean) => void;

/** A tick of the driver `ms` after t0: what failed in it, then its end. */
const tick = (
  failing: FailingBatches,
  ms: number,
  failures: (note: Note) => void,
  isMarked: (batchId: string) => boolean = unmarked,
) => {
  failures((batchId, pass, summary, reading) =>
    failing.failed(batchId, pass, summary, reading, after(ms)),
  );
  return failing.settle(isMarked, after(ms));
};

const drive = (note: Note): void => note('1-1', 'drive', 'boom', false);
// A reading that fails, and then an effect.
const readingAndEffect = (note: Note): void => {
  note('1-1', 'supervisor', 'cannot read', true);
  note('1-1', 'effects', 'cannot push', false);
};
const effectOnly = (note: Note): void => note('1-1', 'effects', 'cannot push', false);
const over = (pass: FailingPass, summary: string, since: Date, reading = false) => ({
  batchId: '1-1',
  pass,
  summary,
  since: since.toISOString(),
  reading,
});

describe('createFailingBatches', () => {
  it('gives a batch only once it has failed for an hour', () => {
    const failing = createFailingBatches();
    assert.deepStrictEqual(tick(failing, 0, drive), []);
    assert.deepStrictEqual(tick(failing, hour - 1, drive), []);
    assert.deepStrictEqual(tick(failing, hour, drive), [over('drive', 'boom', t0)]);
  });

  it('keeps the clock of its first failure while the pass and the summary change', () => {
    const failing = createFailingBatches();
    tick(failing, 0, (note) => note('1-1', 'drive', 'first', false));
    tick(failing, 30 * minute, (note) => note('1-1', 'cleanup', 'second', false));
    assert.deepStrictEqual(
      tick(failing, hour, (note) => note('1-1', 'effects', 'third', false)),
      [over('effects', 'third', t0)],
    );
  });

  it('forgets a batch that did not fail in a tick, so its clock starts again', () => {
    const failing = createFailingBatches();
    tick(failing, 0, drive);
    assert.equal(failing.has('1-1'), true);
    // A clean tick: it goes.
    assert.deepStrictEqual(
      tick(failing, 30 * minute, () => {}),
      [],
    );
    assert.equal(failing.has('1-1'), false);
    // It fails again at the hour: a new clock, not the one that began at t0.
    assert.deepStrictEqual(tick(failing, hour, drive), []);
    assert.deepStrictEqual(tick(failing, 2 * hour, drive), [over('drive', 'boom', after(hour))]);
  });

  it('keeps a clock for each batch', () => {
    const failing = createFailingBatches();
    tick(failing, 0, (note) => note('1-1', 'drive', 'old', false));
    const both = (note: Note) => {
      note('1-1', 'drive', 'old', false);
      note('2-1', 'runs', 'new', false);
    };
    tick(failing, 30 * minute, both);
    assert.deepStrictEqual(tick(failing, hour, both), [over('drive', 'old', t0)]);
    assert.equal(failing.has('2-1'), true);
  });

  it('says its readings are over the hour when they failed that long, in their words', () => {
    const failing = createFailingBatches();
    assert.deepStrictEqual(tick(failing, 0, readingAndEffect), []);
    assert.deepStrictEqual(tick(failing, hour, readingAndEffect), [
      over('supervisor', 'cannot read', t0, true),
    ]);
  });

  it('says what failed last, no reading, when the readings failed for less than the hour', () => {
    const failing = createFailingBatches();
    // An effect fails from the start; the readings join half an hour later.
    tick(failing, 0, effectOnly);
    tick(failing, 30 * minute, readingAndEffect);
    assert.deepStrictEqual(tick(failing, hour, readingAndEffect), [
      over('effects', 'cannot push', t0),
    ]);
  });

  it('starts the clock of its readings again when a tick has none fail', () => {
    const failing = createFailingBatches();
    tick(failing, 0, readingAndEffect);
    // The readings are well, an effect still fails.
    tick(failing, 30 * minute, effectOnly);
    assert.deepStrictEqual(tick(failing, hour, readingAndEffect), [
      over('effects', 'cannot push', t0),
    ]);
  });

  it('starts the clocks again once a person took off its mark', () => {
    const failing = createFailingBatches();
    tick(failing, 0, drive);
    assert.deepStrictEqual(tick(failing, hour, drive), [over('drive', 'boom', t0)]);
    // The driver writes the mark; the next tick finds it gone.
    failing.marked('1-1');
    assert.deepStrictEqual(tick(failing, hour + minute, drive), []);
    assert.deepStrictEqual(tick(failing, 2 * hour, drive), []);
    assert.deepStrictEqual(tick(failing, 2 * hour + minute, drive), [
      over('drive', 'boom', after(hour + minute)),
    ]);
  });

  it('keeps the clocks of a batch whose mark is still there', () => {
    const failing = createFailingBatches();
    tick(failing, 0, drive);
    failing.marked('1-1');
    assert.deepStrictEqual(tick(failing, hour, drive, marked), [over('drive', 'boom', t0)]);
    assert.deepStrictEqual(tick(failing, hour + minute, drive, marked), [
      over('drive', 'boom', t0),
    ]);
  });

  it('starts the clocks again when a mark it saw is gone, though it never wrote it', () => {
    const failing = createFailingBatches();
    tick(failing, 0, drive, marked);
    assert.deepStrictEqual(tick(failing, hour - minute, drive), []);
    assert.deepStrictEqual(tick(failing, hour, drive), []);
    assert.deepStrictEqual(tick(failing, 2 * hour - minute, drive), [
      over('drive', 'boom', after(hour - minute)),
    ]);
  });

  it('starts the clock of its readings again with the mark, so they count from then', () => {
    const failing = createFailingBatches();
    tick(failing, 0, readingAndEffect, marked);
    assert.deepStrictEqual(tick(failing, hour - minute, readingAndEffect), []);
    assert.deepStrictEqual(tick(failing, 2 * hour - minute, readingAndEffect), [
      over('supervisor', 'cannot read', after(hour - minute), true),
    ]);
  });

  it('ignores the mark of a batch that is not failing', () => {
    const failing = createFailingBatches();
    failing.marked('9-9');
    assert.equal(failing.has('9-9'), false);
    assert.deepStrictEqual(failing.settle(unmarked, t0), []);
  });
});
