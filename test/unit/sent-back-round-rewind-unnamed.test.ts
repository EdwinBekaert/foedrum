// The round a rewind with a note scheduled (ADR 1639), when the run before it named no test.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sentBackRound } from '../../src/checks/step-commits.ts';
import { attemptStartedAt } from '../helpers/gauge-attempts.ts';
import { batchOf, rewoundTo } from '../helpers/rewind-events.ts';

const base = 'a'.repeat(40);
const roundStart = 'd'.repeat(40);

describe('sentBackRound for a rewound round after a run that named no test', () => {
  it('names no red test', () => {
    const batch = batchOf([
      ...attemptStartedAt('gauge', 1, base),
      rewoundTo('gauge', 'Rewrite these tests on eventBuilders'),
      ...attemptStartedAt('gauge', 2, roundStart),
    ]);
    assert.deepEqual(
      sentBackRound(batch, 'gauge', () => false),
      { from: roundStart, redTests: [] },
    );
  });
});
