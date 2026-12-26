// A learning batch that ended without asking its list (no proposal kept, or a person cancelled it)
// has nothing more to ask: it counts as asked, so the schedule after it is not held off for good.
// A batch still waiting on its gate or brewing, or Stuck for another reason, has not. Over a folded
// state built from batches: no store, no process.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Batch } from '../../src/engine/fold.ts';
import { learningAsked } from '../../src/engine/schedules.ts';
import type { StuckReason } from '../../src/schemas/events.ts';
import { stateOf, stuckBatch } from '../helpers/stuck-reasons.ts';

const blocked: StuckReason = {
  kind: 'blocked',
  stepId: 'crop',
  blockerKind: 'environment',
  summary: 'No batch to learn from',
};
const repitch: Partial<Batch> = {
  recipe: { name: 'repitch', reason: 'the label recipe:repitch', source: 'label' },
};

/** A repitch batch of issue 41 in `lane`, whatever it was Stuck with. */
const inLane = (lane: Batch['lane'], more: Partial<Batch> = {}): Batch => ({
  ...stuckBatch(blocked, ['retry'], repitch),
  lane,
  ...more,
});

describe('learningAsked for a batch that ended', () => {
  it('is true for a repitch batch on tap, which ended with no question', () => {
    const state = stateOf(inLane({ kind: 'on_tap', pullRequests: [] }));
    assert.equal(learningAsked(state, 41, 'repitch'), true);
  });

  it('is true for a repitch batch a person cancelled', () => {
    const state = stateOf(inLane({ kind: 'cancelled', by: 'ann', via: 'terminal' }));
    assert.equal(learningAsked(state, 41, 'repitch'), true);
  });

  it('is false for a repitch batch that is ordered or conditioning, not ended', () => {
    const ordered = inLane({ kind: 'ordered', routeBy: '2026-11-29T20:04:00.000Z' });
    assert.equal(learningAsked(stateOf(ordered), 41, 'repitch'), false);
    const waiting = inLane({
      kind: 'conditioning',
      on: { kind: 'merge', pullRequest: 'https://github.com/acme/api/pull/12' },
      remindAt: '2026-11-29T20:04:00.000Z',
    });
    assert.equal(learningAsked(stateOf(waiting), 41, 'repitch'), false);
  });

  it('is false for an ended batch of another recipe, another issue or a target repository', () => {
    const ended = { kind: 'on_tap', pullRequests: [] } as const;
    const stout = inLane(ended, {
      recipe: { name: 'stout', reason: 'the label recipe:stout', source: 'label' },
    });
    assert.equal(learningAsked(stateOf(stout), 41, 'repitch'), false);
    assert.equal(learningAsked(stateOf(inLane(ended)), 42, 'repitch'), false);
    assert.equal(learningAsked(stateOf(inLane(ended, { repo: 'acme/app' })), 41, 'repitch'), false);
  });
});
