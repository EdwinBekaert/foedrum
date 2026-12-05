// The words after a Ready batch's state name every attempt that waits (ADR 0456).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readyWords } from '../../src/engine/batch-state.ts';
import type { Attempt, Batch, Step } from '../../src/engine/fold.ts';

const deadlineAt = '2026-12-01T10:00:00.000Z';
const scheduled = (attempt: number): Attempt => ({ phase: 'scheduled', attempt, deadlineAt });
const failed = (attempt: number): Attempt => ({
  phase: 'finished',
  attempt,
  deadlineAt,
  startedAt: deadlineAt,
  finishedAt: deadlineAt,
  outcome: { kind: 'failed', retryable: true, reason: 'tests fail' },
});
const stepOf = (id: string, ...attempts: Attempt[]): [string, Step] => [
  id,
  { id, inputs: [], attempts: new Map(attempts.map((each) => [each.attempt, each])) },
];
const brewingWith = (...steps: [string, Step][]): Batch => ({
  id: '1-1',
  issue: 1,
  recipe: { name: 'nip', reason: 'label', source: 'label' },
  lane: { kind: 'brewing' },
  steps: new Map(steps),
  rewinds: [],
});

describe('readyWords', () => {
  it('names the attempt that waits, `is scheduled`', () => {
    assert.equal(
      readyWords(brewingWith(stepOf('gauge', scheduled(2)))),
      'gauge #2 is scheduled, not started yet',
    );
  });

  it('names each attempt that waits, `are scheduled`, and none of a step with no attempt under way', () => {
    assert.equal(
      readyWords(
        brewingWith(
          stepOf('plan', failed(1)),
          stepOf('implement', scheduled(1)),
          stepOf('review', failed(1), scheduled(2)),
        ),
      ),
      'implement #1, review #2 are scheduled, not started yet',
    );
  });
});
