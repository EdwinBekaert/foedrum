// A learning batch has asked its list once it was Stuck with the question, though a person has
// answered since: serve's hourly read may come after the answer. A target repository's issue of the
// same number is no Brewery issue. Over a folded state built from batches: no store, no process.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Batch, Stop } from '../../src/engine/fold.ts';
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
const blocked: StuckReason = {
  kind: 'blocked',
  stepId: 'crop',
  blockerKind: 'environment',
  summary: 'No batch to learn from',
};
const repitch: Partial<Batch> = {
  recipe: { name: 'repitch', reason: 'the label recipe:repitch', source: 'label' },
};

const stop = (order: number, reason: StuckReason): Stop => ({
  order,
  fingerprint: `stop-${order}`,
  reason,
  resolution: { command: 'answer', by: 'ann', via: 'terminal' },
});

/** A repitch batch of issue 41 that is brewing again, with the stops it made. */
const brewingAfter = (...stops: Stop[]): Batch => ({
  ...stuckBatch(asking, ['answer'], repitch),
  lane: { kind: 'brewing' },
  stops,
});

describe('learningAsked after the answer', () => {
  it('is true for a repitch batch that is brewing again after its question was answered', () => {
    assert.equal(learningAsked(stateOf(brewingAfter(stop(1, asking))), 41, 'repitch'), true);
  });

  it('is false for a repitch batch whose only stops were of another reason', () => {
    assert.equal(learningAsked(stateOf(brewingAfter(stop(1, blocked))), 41, 'repitch'), false);
  });

  it('is true when the question came after another stop', () => {
    const state = stateOf(brewingAfter(stop(1, blocked), stop(2, asking)));
    assert.equal(learningAsked(state, 41, 'repitch'), true);
  });

  it('is false for a batch of another recipe that was asked and answered', () => {
    const other: Batch = {
      ...brewingAfter(stop(1, asking)),
      recipe: { name: 'stout', reason: 'the label recipe:stout', source: 'label' },
    };
    assert.equal(learningAsked(stateOf(other), 41, 'repitch'), false);
  });
});

describe('learningAsked for a target repository’s issue', () => {
  it('is false for a repitch batch of a target repository’s issue of the same number', () => {
    const claimed = stuckBatch(asking, ['answer'], { ...repitch, repo: 'acme/app' });
    assert.equal(learningAsked(stateOf(claimed), 41, 'repitch'), false);
    // The same batch without a repository is the Brewery's.
    const own = stateOf(stuckBatch(asking, ['answer'], repitch));
    assert.equal(learningAsked(own, 41, 'repitch'), true);
  });
});
