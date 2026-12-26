// Whether the learning batch of a Brewery issue has asked its list: the batch brews the recipe asked
// about and is Stuck with the question of its cropper step, which is what lets the schedule that runs
// after that recipe's open its issue. Over a folded state built from batches: no store, no process.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Batch } from '../../src/engine/fold.ts';
import { learningAsked } from '../../src/engine/schedules.ts';
import type { StuckReason } from '../../src/schemas/events.ts';
import { stateOf, stuckBatch } from '../helpers/stuck-reasons.ts';

const asking: StuckReason = {
  kind: 'needs_input',
  stepId: 'crop',
  questions: [
    {
      q: 'Which proposals do you accept?',
      options: ['1', 'none'],
      recommended: 'none',
      whyBlocking: 'A person accepts what the Brewery learns',
    },
  ],
};
const repitch: Partial<Batch> = {
  recipe: { name: 'repitch', reason: 'the label recipe:repitch', source: 'label' },
};

describe('learningAsked', () => {
  it('is true for a repitch batch of the issue that is Stuck with its question', () => {
    const state = stateOf(stuckBatch(asking, ['answer', 'retry'], repitch));
    assert.equal(learningAsked(state, 41, 'repitch'), true);
  });

  it('answers for the learning recipe it is given, whatever its name', () => {
    const state = stateOf(
      stuckBatch(asking, ['answer'], {
        recipe: { name: 'house-repitch', reason: 'the label', source: 'label' },
      }),
    );
    assert.equal(learningAsked(state, 41, 'house-repitch'), true);
    assert.equal(learningAsked(state, 41, 'repitch'), false);
  });

  it('is false for a repitch batch Stuck for another reason, such as one that failed', () => {
    const blocked: StuckReason = {
      kind: 'blocked',
      stepId: 'crop',
      blockerKind: 'environment',
      summary: 'No batch to learn from',
    };
    const state = stateOf(stuckBatch(blocked, ['retry', 'cancel'], repitch));
    assert.equal(learningAsked(state, 41, 'repitch'), false);
  });

  it('is false for a repitch batch that is not Stuck', () => {
    const state = stateOf({
      ...stuckBatch(asking, ['answer'], repitch),
      lane: { kind: 'brewing' },
    });
    assert.equal(learningAsked(state, 41, 'repitch'), false);
  });

  it('is false for a batch of another recipe that is Stuck with a question', () => {
    const state = stateOf(
      stuckBatch(asking, ['answer'], {
        recipe: { name: 'stout', reason: 'the label recipe:stout', source: 'label' },
      }),
    );
    assert.equal(learningAsked(state, 41, 'repitch'), false);
  });

  it('is false for a batch of another issue', () => {
    const state = stateOf(stuckBatch(asking, ['answer'], repitch));
    assert.equal(learningAsked(state, 42, 'repitch'), false);
  });

  it('is false when the Brewery holds no batch of the issue', () => {
    assert.equal(learningAsked(stateOf(), 41, 'repitch'), false);
  });

  it('reads the batch of the issue among others', () => {
    const state = stateOf(
      stuckBatch(asking, ['answer'], { ...repitch, id: '40-1', issue: 40 }),
      stuckBatch(asking, ['answer'], { ...repitch, id: '41-1', issue: 41 }),
      {
        ...stuckBatch(asking, ['answer'], repitch),
        id: '43-1',
        issue: 43,
        lane: { kind: 'brewing' },
      },
    );
    assert.equal(learningAsked(state, 41, 'repitch'), true);
    assert.equal(learningAsked(state, 43, 'repitch'), false);
  });
});
