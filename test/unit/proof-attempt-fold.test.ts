// A prove attempt's worktree is made at its source's commit and removed with its batch: its success
// is no task tree and no start of its batch, so no later attempt continues from it and the cleanup
// never keeps its branch as work nobody pushed (ADR 1192g).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { worktreeClaims } from '../../src/engine/worktree-claims.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, proofChosenEvent, recipeChosenBy } from '../helpers/events.ts';

const sourceStart = 'a'.repeat(40);
const proofTip = 'b'.repeat(40);
const worktree = (stepId: string, commit: string) => ({
  repo: 'acme/web',
  path: `work/b1-${stepId}`,
  branch: `foedrum/b1/${stepId}/1`,
  commit,
});

/** Batch b1, whose `stepId` attempt 1 ran in a worktree at `commit` and succeeded. */
const succeeded = (stepId: string, commit: string, proves: boolean): Event[] => {
  const ref = { batchId: 'b1', stepId, attempt: 1 };
  return [
    eventBuilders['step.scheduled'](ref),
    ...(proves
      ? [proofChosenEvent({ ...ref, source: { batch: '908-1', step: 'taste', attempt: 1 } })]
      : []),
    eventBuilders['step.started']({ ...ref, worktree: worktree(stepId, commit) }),
    eventBuilders['step.finished'](ref),
  ];
};

const ordered: Event[] = [
  eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 } }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'repitch', reason: 'label' }),
];

describe('a prove attempt that succeeded (ADR 1192g)', () => {
  it('leaves its batch with no task tree and no start, so its branch is no unpushed work', () => {
    const state = fold([...ordered, ...succeeded('prove', proofTip, true)]);
    const batch = state.batches.get('b1');
    assert.equal(batch?.taskTree, undefined);
    assert.equal(batch?.starts, undefined);
    const claims = worktreeClaims(
      fold([
        ...ordered,
        ...succeeded('prove', proofTip, true),
        eventBuilders['batch.on_tap']({ batchId: 'b1' }),
      ]),
      [],
    );
    assert.deepEqual([...(claims.unpushed ?? [])], []);
  });

  it('keeps the task tree of the attempt before it, which an attempt that proves nothing moves', () => {
    const before = fold([...ordered, ...succeeded('crop', sourceStart, false)]).batches.get('b1');
    assert.deepEqual(before?.taskTree, {
      kind: 'attempt',
      stepId: 'crop',
      attempt: 1,
      repo: 'acme/web',
    });
    const after = fold([
      ...ordered,
      ...succeeded('crop', sourceStart, false),
      ...succeeded('prove', proofTip, true),
    ]).batches.get('b1');
    assert.deepEqual(after?.taskTree, before?.taskTree);
    assert.deepEqual(after?.starts, before?.starts);
  });
});
