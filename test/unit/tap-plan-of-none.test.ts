// The plan of a run of no tests, `1..0`, as parseTap reads it (#1344, ADR 0544): only the whole
// line is the plan, so each text beside it that is not one still has no test point and is refused.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseTap } from '../../src/formats/tap.ts';

describe('parseTap of a plan of no tests', () => {
  it('reads a plan 1..0 with spaces after it as a run of no tests', () => {
    const read = parseTap('TAP version 13\n1..0   \n');
    assert.equal(read.readable, true);
    assert.deepEqual(read.readable ? read.report.tests : undefined, []);
  });

  it('refuses a line that only starts, ends or continues like the plan 1..0', () => {
    for (const plan of ['11..0', ' 1..0', '1..01', '1..0 junk', '1..0x', '#1..0']) {
      const read = parseTap(`TAP version 13\n${plan}\n`);
      assert.equal(read.readable, false, plan);
      assert.equal(read.readable ? '' : read.reason, 'it has no TAP test point', plan);
    }
  });
});
