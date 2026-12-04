// Which attempts the recommendation of a stop reads (#1283, ADR 0494): only two that finished failed,
// and the reason it prints is shown as the surface shows a failure reason.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Attempt, Batch } from '../../src/engine/fold.ts';
import { cannotTellText } from '../../src/engine/stuck-text.ts';
import { expiredLeaseReason, lostReason } from '../../src/engine/supervisor.ts';
import { failedAttempt as failed } from '../helpers/failed-attempt.ts';
import { statusCommentOf } from '../helpers/status-comment.ts';
import { stuckBatch } from '../helpers/stuck-reasons.ts';

/** A batch Stuck on the attempts of `green`, which ran `attempts` in the order given. */
const greenRan = (attempts: readonly Attempt[]): Batch =>
  stuckBatch(
    { kind: 'attempts_exhausted', stepId: 'green', attempts: attempts.length, lastReason: 'x' },
    ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
    {
      steps: new Map([
        [
          'green',
          { id: 'green', inputs: [], attempts: new Map(attempts.map((one) => [one.attempt, one])) },
        ],
      ]),
    },
  );

const textOf = (batch: Batch): string => {
  const { lane } = batch;
  assert.equal(lane.kind, 'stuck');
  return cannotTellText(batch, lane.reason, '41', (text) => text);
};

const CANNOT_TELL = "Foedrum cannot tell which option is right: read the batch's replay";

describe('the attempts a recommendation reads (#1283)', () => {
  it('keeps the cannot-tell line when the last attempt did not finish', () => {
    const last: Attempt = {
      phase: 'scheduled',
      attempt: 3,
      deadlineAt: '2026-11-29T21:00:00.000Z',
    };
    const text = textOf(greenRan([failed(1, 'tests fail'), failed(2, 'tests fail'), last]));
    assert.ok(text.startsWith(CANNOT_TELL), text);
  });

  it('keeps the cannot-tell line when the last attempt succeeded', () => {
    const passed: Attempt = {
      ...failed(2, 'tests fail'),
      outcome: { kind: 'succeeded', output: {} },
    };
    const text = textOf(greenRan([failed(1, 'tests fail'), passed]));
    assert.ok(text.startsWith(CANNOT_TELL), text);
  });

  it('counts the reason of an attempt only when its outcome is a failure', () => {
    // No outcome but a failed one holds a reason; a stray one shows the kind decides, not the reason.
    const stray = { reason: 'tests fail' };
    const cancelled: Attempt = {
      ...failed(2, 'tests fail'),
      outcome: { kind: 'cancelled', ...stray },
    };
    const text = textOf(greenRan([failed(1, 'tests fail'), cancelled]));
    assert.ok(text.startsWith(CANNOT_TELL), text);
  });

  it('reads the attempts by their numbers, whatever order they were recorded in', () => {
    const text = textOf(
      greenRan([failed(3, 'tests fail'), failed(1, 'lint fails'), failed(2, 'tests fail')]),
    );
    assert.match(text, /^Foedrum does not recommend foedrum retry 41/);
  });

  it('writes the reason on one line', () => {
    const text = textOf(greenRan([failed(1, 'tests\n  fail'), failed(2, 'tests\n  fail')]));
    assert.match(text, /\(tests fail\)/);
  });

  it('writes a lost attempt in plain words, without its lease owner or a UTC time', () => {
    const lost = lostReason(expiredLeaseReason('cellar', new Date('2026-10-31T14:05:04.640Z')));
    const text = textOf(greenRan([failed(1, lost), failed(2, lost)]));
    assert.match(text, /the Cellar running it stopped, so its lease ran out/);
    assert.ok(!text.includes('lease of') && !text.includes('14:05:04'), text);
  });

  it('leaves out a reason that looks like a secret in the status comment', () => {
    const key = ['ghp', 'k'.repeat(30)].join('_');
    const comment = statusCommentOf(greenRan([failed(1, `bad ${key}`), failed(2, `bad ${key}`)]));
    assert.match(comment, /does not recommend/);
    assert.ok(!comment.includes(key), comment);
  });
});
