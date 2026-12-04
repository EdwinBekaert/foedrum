// What a driver says of the batches that threw in its passes (ADR 0328): one line per batch and pass
// until its message changes, a moving time or count not counting as a change (ADR 0335), and which
// batches recovered. Plain calls: no clock, no timer (ADR 0021).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createFailureLines } from '../../src/engine/failure-lines.ts';

describe('createFailureLines', () => {
  it('says a failure once, and says it again when the message changes', () => {
    const lines = createFailureLines();
    assert.equal(lines.failed('effect', '1-1', 'cannot push'), true);
    assert.equal(lines.failed('effect', '1-1', 'cannot push'), false);
    assert.equal(lines.failed('effect', '1-1', 'cannot push'), false);
    assert.equal(lines.failed('effect', '1-1', 'cannot fetch'), true);
    assert.equal(lines.failed('effect', '1-1', 'cannot fetch'), false);
  });

  it('takes a message whose numbers moved for the same one', () => {
    const lines = createFailureLines();
    assert.equal(lines.failed('mark', '1-1', 'waited 12 s since 2026-10-15T12:00:00Z'), true);
    assert.equal(lines.failed('mark', '1-1', 'waited 4071 s since 2026-10-15T13:07:51Z'), false);
    // Other words are another message, whatever their numbers.
    assert.equal(lines.failed('mark', '1-1', 'refused 4071 s since 2026-10-15T13:07:51Z'), true);
  });

  it('keeps a line for each pass and each batch', () => {
    const lines = createFailureLines();
    assert.equal(lines.failed('effect', '1-1', 'boom'), true);
    assert.equal(lines.failed('command', '1-1', 'boom'), true);
    assert.equal(lines.failed('effect', '2-1', 'boom'), true);
    assert.equal(lines.failed('effect', '1-1', 'boom'), false);
    assert.equal(lines.failed('command', '1-1', 'boom'), false);
    assert.equal(lines.failed('effect', '2-1', 'boom'), false);
  });

  it('gives the batches that did not fail in a run, once', () => {
    const lines = createFailureLines();
    lines.failed('effect', '1-1', 'boom');
    lines.failed('effect', '2-1', 'boom');
    // The run in which both failed: none recovered.
    assert.deepStrictEqual(lines.passed('effect'), []);
    // The next run: 1-1 fails again, 2-1 does not.
    lines.failed('effect', '1-1', 'boom');
    assert.deepStrictEqual(lines.passed('effect'), ['2-1']);
    // 2-1 was given and forgotten.
    lines.failed('effect', '1-1', 'boom');
    assert.deepStrictEqual(lines.passed('effect'), []);
    assert.deepStrictEqual(lines.passed('effect'), ['1-1']);
    assert.deepStrictEqual(lines.passed('effect'), []);
  });

  it('counts a batch whose message changed as still failing', () => {
    const lines = createFailureLines();
    lines.failed('effect', '1-1', 'boom');
    lines.passed('effect');
    lines.failed('effect', '1-1', 'bang');
    assert.deepStrictEqual(lines.passed('effect'), []);
  });

  it('says a failure again once the batch recovered', () => {
    const lines = createFailureLines();
    lines.failed('effect', '1-1', 'boom');
    lines.passed('effect');
    assert.deepStrictEqual(lines.passed('effect'), ['1-1']);
    assert.equal(lines.failed('effect', '1-1', 'boom'), true);
  });

  it('ends a run of one pass without touching the others', () => {
    const lines = createFailureLines();
    lines.failed('effect', '1-1', 'boom');
    lines.failed('command', '1-1', 'boom');
    lines.passed('effect');
    assert.deepStrictEqual(lines.passed('effect'), ['1-1']);
    // The command pass has not ended a run yet: its batch has not recovered.
    assert.deepStrictEqual(lines.passed('command'), []);
    assert.deepStrictEqual(lines.passed('command'), ['1-1']);
  });

  it('gives none for a pass it never heard of', () => {
    assert.deepStrictEqual(createFailureLines().passed('effect'), []);
  });
});
