// The forms of `foedrum answer` at a findings stop whose findings are all under `.claude/` (#1756,
// ADR 1266): `ignore` alone, since the engine refuses `fix` there. These are the forms a missing
// answer and the interactive prompt print.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { answerFormsOf } from '../../src/engine/stuck-text.ts';
import type { StuckReason } from '../../src/schemas/events.ts';
import { onCode, stopWithOpenFindings } from '../helpers/gauger-answer-stop.ts';

const onClaude = {
  file: '.claude/rules/demo.md',
  line: 11,
  severity: 'minor',
  why: 'the page still names four Tasters',
  introduced: true,
  confidence: 0.9,
} as const;

const reasonOf = (open: Parameters<typeof stopWithOpenFindings>[0]): StuckReason => {
  const lane = fold(stopWithOpenFindings(open)).batches.get('b1')?.lane;
  assert.ok(lane?.kind === 'stuck', JSON.stringify(lane));
  return lane.reason;
};

describe('the forms of answer at a findings stop', () => {
  it('give ignore alone when every open finding is under .claude/', () => {
    assert.deepStrictEqual(answerFormsOf(reasonOf({ open: [onClaude] })), ['ignore <numbers>']);
  });

  it('give fix and ignore when a finding is about code too: regression test', () => {
    assert.deepStrictEqual(answerFormsOf(reasonOf({ open: [onClaude, onCode] })), [
      'fix <numbers> ignore <numbers> [--note "<text>"]',
      'fix all [--note "<text>"]',
    ]);
  });
});
