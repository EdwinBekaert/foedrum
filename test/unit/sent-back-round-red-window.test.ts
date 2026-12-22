// Which rounds of a chain of rounds red sent back count for `startedOnCode` (#1937): the chain is
// found from the batch's attempts, not by counting from the end of the commit ranges, which drop a
// round that commits nothing when the round after it starts at the same commit.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { startedOnCode } from '../../src/checks/step-commits.ts';
import type { Event } from '../../src/schemas/events.ts';
import { attemptStartedAt, gaugeSentBack, redFailedAt, tipOf } from '../helpers/gauge-attempts.ts';
import { batchOf } from '../helpers/rewind-events.ts';

const base = 'a'.repeat(40);
const codeStart = 'f'.repeat(40);
const refusal = 'no test fails, so none shows the behaviour missing';

const first = attemptStartedAt('gauge', 1, base);
const refused = (attempt: number): Event[] => redFailedAt(attempt, refusal);

describe('startedOnCode over a chain of rounds red sent back that commit nothing (#1937)', () => {
  // Round 2 started on code, round 3 did not and a Taster sent it; red refused it, and refused
  // round 4, which commits nothing, before round 5 started at the same commit.
  const events = (): Event[] => [
    ...first,
    ...gaugeSentBack(2, 'implement', 'findings', codeStart),
    ...gaugeSentBack(3, 'taste-tests', 'findings', tipOf(2)),
    ...refused(1),
    ...gaugeSentBack(4, 'red', 'failed', tipOf(3)),
    ...refused(2),
    ...gaugeSentBack(5, 'red', 'failed', tipOf(3)),
  ];
  // The ranges of the step: round 4 has no range, as round 5 starts where it started.
  const rounds = [
    { from: base, to: tipOf(1) },
    { from: codeStart, to: tipOf(2) },
    { from: tipOf(2), to: tipOf(3) },
    { from: tipOf(3), to: tipOf(3) },
  ];

  it('counts the chain as on code when the round it starts at directly follows a round on code, though a round of it has no range', () => {
    assert.equal(startedOnCode(batchOf(events()), 'gauge', rounds, tipOf(3), 'red'), true);
  });

  it('is true when the round the chain starts at started on code, whatever its rounds commit', () => {
    const onCode = [
      ...first,
      ...gaugeSentBack(2, 'implement', 'findings', codeStart),
      ...refused(1),
      ...gaugeSentBack(3, 'red', 'failed', tipOf(2)),
      ...refused(2),
      ...gaugeSentBack(4, 'red', 'failed', tipOf(2)),
    ];
    // No range starts where the latest round started, so only the start of the chain finds one.
    const ranges = [
      { from: base, to: tipOf(1) },
      { from: codeStart, to: tipOf(2) },
    ];
    assert.equal(startedOnCode(batchOf(onCode), 'gauge', ranges, tipOf(2), 'red'), true);
  });

  it('is false when the round the chain starts at has no range', () => {
    const without = [
      { from: base, to: tipOf(1) },
      { from: tipOf(3), to: tipOf(3) },
    ];
    assert.equal(startedOnCode(batchOf(events()), 'gauge', without, tipOf(3), 'red'), false);
  });
});
