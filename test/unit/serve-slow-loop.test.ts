// A serve loop that took longer than 60 s (#1566): the rule that tells a slow loop from a quick one,
// the three slowest parts it names with their batch, and the lines serve, status and doctor say of
// it. Plain data and no clock: the loop's length is given.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lastSlowLoopLine, slowLoopLine, slowLoopOf } from '../../src/cli/serve-slow-loop.ts';
import type { LoopPart, SlowLoop } from '../../src/engine/event-store.ts';

const AT = new Date('2026-12-06T15:26:40.000Z');
const SECOND = 1000;

const tick = (ms: number): LoopPart => ({ part: 'tick', ms });
const drive = (batchId: string, ms: number): LoopPart => ({ part: 'drive', batchId, ms });

describe('slowLoopOf', () => {
  it('is no slow loop when the loop took 59 s', () => {
    assert.equal(slowLoopOf({ at: AT, ms: 59 * SECOND, parts: [tick(59 * SECOND)] }), undefined);
  });

  it('is no slow loop when the loop took exactly 60 s', () => {
    assert.equal(slowLoopOf({ at: AT, ms: 60 * SECOND, parts: [tick(60 * SECOND)] }), undefined);
  });

  it('is a slow loop when the loop took a millisecond over 60 s', () => {
    const slow = slowLoopOf({ at: AT, ms: 60 * SECOND + 1, parts: [tick(60 * SECOND + 1)] });
    assert.deepEqual(slow, { at: AT, ms: 60 * SECOND + 1, slowest: [tick(60 * SECOND + 1)] });
  });

  it('is a slow loop when the loop took 61 s, with when it ended and how long it took', () => {
    const slow = slowLoopOf({ at: AT, ms: 61 * SECOND, parts: [tick(61 * SECOND)] });
    assert.equal(slow?.at.toISOString(), AT.toISOString());
    assert.equal(slow?.ms, 61 * SECOND);
  });

  it('names the three slowest parts, the slowest first, whatever order they came in', () => {
    const slow = slowLoopOf({
      at: AT,
      ms: 90 * SECOND,
      parts: [
        { part: 'intake poll', ms: 2 * SECOND },
        drive('12-1', 30 * SECOND),
        { part: 'rack poll', ms: 70 * SECOND },
        drive('13-1', 50 * SECOND),
        { part: 'merged checks poll', ms: 4 * SECOND },
      ],
    });
    assert.deepEqual(slow?.slowest, [
      { part: 'rack poll', ms: 70 * SECOND },
      drive('13-1', 50 * SECOND),
      drive('12-1', 30 * SECOND),
    ]);
  });

  it('keeps the batch of each drive it names, so two drives of one loop stay apart', () => {
    const slow = slowLoopOf({
      at: AT,
      ms: 100 * SECOND,
      parts: [drive('12-1', 40 * SECOND), drive('14-2', 45 * SECOND)],
    });
    assert.deepEqual(
      slow?.slowest.map(({ batchId }) => batchId),
      ['14-2', '12-1'],
    );
  });

  it('names all the parts when the loop had fewer than three', () => {
    const slow = slowLoopOf({
      at: AT,
      ms: 61 * SECOND,
      parts: [tick(61 * SECOND), { part: 'intake poll', ms: SECOND }],
    });
    assert.deepEqual(slow?.slowest, [tick(61 * SECOND), { part: 'intake poll', ms: SECOND }]);
  });
});

describe('slowLoopLine', () => {
  it('says how long the loop took and its slowest parts, a drive with its batch', () => {
    const slow: SlowLoop = {
      at: AT,
      ms: 61 * SECOND,
      slowest: [
        tick(61 * SECOND),
        drive('12-1', 60 * SECOND),
        { part: 'intake poll', ms: 2 * SECOND },
      ],
    };
    assert.equal(
      slowLoopLine(slow),
      'a loop took 61 s; slowest: tick 61 s, drive 12-1 60 s, intake poll 2 s',
    );
  });

  it('says the one part there is', () => {
    const slow: SlowLoop = {
      at: AT,
      ms: 75 * SECOND,
      slowest: [{ part: 'rack poll', ms: 75 * SECOND }],
    };
    assert.equal(slowLoopLine(slow), 'a loop took 75 s; slowest: rack poll 75 s');
  });
});

describe('lastSlowLoopLine', () => {
  it('says when the last slow loop ended, to the minute in UTC, how long it took and its slowest parts', () => {
    const slow: SlowLoop = {
      at: AT,
      ms: 61 * SECOND,
      slowest: [tick(61 * SECOND), drive('12-1', 60 * SECOND)],
    };
    assert.equal(
      lastSlowLoopLine(slow),
      'the last slow loop of serve ended 2026-12-06 15:26 UTC and took 61 s; slowest: tick 61 s, drive 12-1 60 s',
    );
  });
});
