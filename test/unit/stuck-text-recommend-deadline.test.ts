// An attempt killed at the step's deadline is not counted by the recommendation of a stop (#1283,
// ADR 0494): its reason reads the same each time, though a retry with a new deadline can pass. The
// recommendation reads the `timedOut` mark its failed outcome records (ADR 0511), not its readings.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Attempt, Batch } from '../../src/engine/fold.ts';
import { cannotTellText } from '../../src/engine/stuck-text.ts';
import type { GravityReading } from '../../src/schemas/events.ts';
import { failedAttempt } from '../helpers/failed-attempt.ts';
import { exitedReading } from '../helpers/readings.ts';
import { stuckBatch } from '../helpers/stuck-reasons.ts';

const REASON = 'the check "test" did not finish by the step\'s deadline';

const timedOut: GravityReading = {
  result: 'killed',
  check: 'test',
  command: 'npm test',
  durationMs: 0,
  killed: 'timed-out',
  tail: '',
};

const failedCheck: GravityReading = exitedReading({ check: 'test', exitCode: 1 });

/** A failed attempt with its `readings`, as the engine records it. */
const failed = (attempt: number, readings: readonly GravityReading[]): Attempt =>
  failedAttempt(attempt, REASON, { readings });

/** A failed attempt the engine records as killed at the step's deadline (ADR 0511). */
const killedAtDeadline = (attempt: number): Attempt =>
  failedAttempt(attempt, REASON, {
    readings: [timedOut],
    outcome: { kind: 'failed', retryable: true, reason: REASON, timedOut: true },
  });

const textOf = (attempts: readonly Attempt[]): string => {
  const batch: Batch = stuckBatch(
    { kind: 'attempts_exhausted', stepId: 'red', attempts: attempts.length, lastReason: REASON },
    ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
    {
      steps: new Map([
        [
          'red',
          { id: 'red', inputs: [], attempts: new Map(attempts.map((one) => [one.attempt, one])) },
        ],
      ]),
    },
  );
  const { lane } = batch;
  assert.equal(lane.kind, 'stuck');
  return cannotTellText(batch, lane.reason, '41', (text) => text);
};

describe('the attempts killed at the deadline a recommendation does not count (#1283)', () => {
  it('keeps the cannot-tell line for two attempts killed at the step deadline', () => {
    const text = textOf([killedAtDeadline(1), killedAtDeadline(2)]);
    assert.match(text, /^Foedrum cannot tell which option is right/);
  });

  it('keeps the cannot-tell line when only the last attempt was killed at the deadline', () => {
    const text = textOf([failed(1, [failedCheck]), killedAtDeadline(2)]);
    assert.match(text, /^Foedrum cannot tell which option is right/);
  });

  it('keeps the cannot-tell line when only the first of the two was killed at the deadline', () => {
    const text = textOf([killedAtDeadline(1), failed(2, [failedCheck])]);
    assert.match(text, /^Foedrum cannot tell which option is right/);
  });

  it('still recommends for two attempts whose deciding reading exited, a later one killed', () => {
    const readings = [failedCheck, timedOut];
    const text = textOf([failed(1, readings), failed(2, readings)]);
    assert.match(text, /^Foedrum does not recommend foedrum retry 41/);
  });

  it('still recommends for two attempts whose deciding reading was killed for too much output', () => {
    const tooMuch: GravityReading = { ...timedOut, killed: 'too-much-output' };
    const text = textOf([failed(1, [tooMuch]), failed(2, [tooMuch])]);
    assert.match(text, /^Foedrum does not recommend foedrum retry 41/);
  });

  it('still recommends for two attempts whose deciding reading was stopped', () => {
    const stopped: GravityReading = { ...timedOut, killed: 'stopped' };
    const text = textOf([failed(1, [stopped]), failed(2, [stopped])]);
    assert.match(text, /^Foedrum does not recommend foedrum retry 41/);
  });

  it('still recommends for two attempts that recorded no readings', () => {
    const text = textOf([failed(1, []), failed(2, [])]);
    assert.match(text, /^Foedrum does not recommend foedrum retry 41/);
  });
});
