// The answer lines of every stop that offers no answer: `stuckOptions` never offers one
// there, so the text writes none, whatever options it is given.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { stuckLines } from '../../src/engine/stuck-text.ts';
import type { StuckReason } from '../../src/schemas/events.ts';
import { stuckCases } from '../helpers/stuck-reasons.ts';

const WITH_ANSWER: StuckReason['kind'][] = [
  'needs_input',
  'order_changed',
  'push_refused',
  'guest_brief',
  'sanitize',
];

describe('the answer lines of a stop that offers no answer (ADR 0467)', () => {
  for (const { name, batch } of stuckCases) {
    if (WITH_ANSWER.includes(name) || name === 'blocked') continue;
    it(`writes no answer line for ${name}`, () => {
      assert.equal(batch.lane.kind, 'stuck');
      if (batch.lane.kind !== 'stuck') return;
      assert.deepEqual(stuckLines(batch.lane.reason, ['answer'], '41'), []);
    });
  }

  it('writes an answer line for each reason that offers one', () => {
    for (const { name, batch } of stuckCases) {
      if (!WITH_ANSWER.includes(name)) continue;
      assert.equal(batch.lane.kind, 'stuck');
      if (batch.lane.kind !== 'stuck') return;
      assert.notDeepEqual(stuckLines(batch.lane.reason, ['answer'], '41'), [], name);
    }
  });
});
