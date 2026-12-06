// The branches of what a stop says that the per-reason tests in stuck-text.test.ts do not reach: the plan
// review at a human gate against the one of a plan, and an answer at a stop that offers none.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Batch } from '../../src/engine/fold.ts';
import { GATE_OUTPUT } from '../../src/engine/recipes.ts';
import { cannotTellText, stuckLines } from '../../src/engine/stuck-text.ts';
import type { StuckReason } from '../../src/schemas/events.ts';
import { stuckBatch } from '../helpers/stuck-reasons.ts';

const review: StuckReason = { kind: 'plan_review', stepId: 'approval', attempt: 1 };

/** A batch Stuck on `review`, whose attempt 1 of `approval` finished with `output`. */
const reviewed = (output: { gate: 'human' } | { summary: string }): Batch =>
  stuckBatch(review, ['approve', 'retry', 'cancel'], {
    steps: new Map([
      [
        'approval',
        {
          id: 'approval',
          inputs: [],
          attempts: new Map([
            [
              1,
              {
                phase: 'finished',
                attempt: 1,
                deadlineAt: '2026-11-29T21:00:00.000Z',
                startedAt: '2026-11-29T20:00:00.000Z',
                finishedAt: '2026-11-29T20:01:00.000Z',
                outcome: { kind: 'succeeded', output },
              },
            ],
          ]),
        },
      ],
    ]),
  });

describe('what a stop says to read (ADR 0467)', () => {
  it('names the replay for a plan review at a human gate, and the plan for a plan', () => {
    const at = cannotTellText(reviewed(GATE_OUTPUT), review, '41', (text) => text);
    assert.equal(
      at,
      "Foedrum cannot tell which option is right: read the batch's replay with foedrum replay 41.",
    );
    const plan = cannotTellText(reviewed({ summary: 'a plan' }), review, '41', (text) => text);
    assert.equal(
      plan,
      'Foedrum cannot tell which option is right: read the plan and its assumptions.',
    );
  });
});

describe('the answer lines of a stop (ADR 0467)', () => {
  it('has the findings line for a findings stop, and none for a stop that offers no answer', () => {
    const blocked: StuckReason = {
      kind: 'blocked',
      stepId: 'taste',
      blockerKind: 'findings',
      summary: 'findings',
    };
    assert.deepEqual(
      stuckLines(blocked, ['answer'], '41').map(({ command }) => command),
      ['foedrum answer 41 fix <numbers> ignore <numbers>'],
    );
    const stopped: StuckReason = {
      kind: 'stopped',
      stepId: 'gauge',
      by: 'a person',
      via: 'terminal',
    };
    assert.deepEqual(stuckLines(stopped, ['answer'], '41'), []);
  });
});
