// The tree the attempt before a check step's attempt passed (ADR 1477).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { baseMergeKey } from '../../src/engine/base-merge.ts';
import { passedTreeBefore } from '../../src/engine/check-readings.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { worktreeAttempt } from '../helpers/worktree-attempt-events.ts';

const passed = { kind: 'succeeded', output: null } as const;
const failed = { kind: 'failed', retryable: false, reason: 'the check "test" failed' } as const;
const first = 'c'.repeat(40);
const recipeChosen = (recipe: string): Event => ({
  type: 'batch.recipe_chosen',
  batchId: '12-1',
  recipe,
  reason: 'l',
  source: 'label',
});

/** What attempt 2 of `green` reads of the attempt before it, over `events` of batch 12-1. */
const treeBefore = (...events: Event[]): string | undefined => {
  const state = fold([
    {
      type: 'batch.ordered',
      batchId: '12-1',
      order: { issue: 12 },
      routeBy: '2026-12-06T12:30:00.000Z',
    },
    ...events,
  ]);
  const batch = state.batches.get('12-1') ?? assert.fail('no batch');
  return passedTreeBefore(state, batch, 'green', 2);
};

describe('passedTreeBefore', () => {
  it('is the commit the attempt before started at, when it succeeded under the same recipe', () => {
    assert.equal(
      treeBefore(
        recipeChosen('pale'),
        ...worktreeAttempt('green', 1, first, passed),
        ...worktreeAttempt('green', 2, 'd'.repeat(40)),
      ),
      first,
    );
  });

  it('is the merge the attempt before made at its start, when it made one', () => {
    const result = { base: 'b'.repeat(40), merged: 'f'.repeat(40) };
    const key = effectKey.encode(baseMergeKey({ batchId: '12-1', stepId: 'green', attempt: 1 }));
    assert.equal(
      treeBefore(
        recipeChosen('pale'),
        ...worktreeAttempt('green', 1, first, passed),
        { type: 'effect.applied', key, result },
        ...worktreeAttempt('green', 2, 'd'.repeat(40)),
      ),
      result.merged,
    );
  });

  it('is none when the attempt before failed', () => {
    assert.equal(
      treeBefore(
        recipeChosen('pale'),
        ...worktreeAttempt('green', 1, first, failed),
        ...worktreeAttempt('green', 2, 'd'.repeat(40)),
      ),
      undefined,
    );
  });

  it('is none when the attempt before was scheduled under another recipe', () => {
    assert.equal(
      treeBefore(
        recipeChosen('pale'),
        ...worktreeAttempt('green', 1, first, passed),
        recipeChosen('deep'),
        ...worktreeAttempt('green', 2, 'd'.repeat(40)),
      ),
      undefined,
    );
  });

  it('is none for a first attempt', () => {
    assert.equal(
      treeBefore(recipeChosen('pale'), ...worktreeAttempt('green', 2, 'd'.repeat(40))),
      undefined,
    );
  });
});
