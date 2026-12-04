// The worktree of a step's first attempt that started (`firstWorktree`): an attempt only scheduled
// has none yet, so it is passed over.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { firstWorktree } from '../../src/checks/step-commits.ts';
import type { Event } from '../../src/schemas/events.ts';
import { batchOf } from '../helpers/rewind-events.ts';

const ref = (attempt: number) => ({ batchId: '12-1', stepId: 'gauge', attempt });
const scheduled = (attempt: number): Event => ({
  type: 'step.scheduled',
  ...ref(attempt),
  deadlineAt: '2026-10-15T13:00:00.000Z',
});
const worktree = {
  repo: 'acme/api',
  path: '/work/acme.api/attempts/12-1/gauge/1',
  branch: 'foedrum/12-1/gauge/1',
  commit: 'c'.repeat(40),
};

describe('firstWorktree', () => {
  it('has no worktree while the step’s only attempt is scheduled and not started', () => {
    assert.equal(firstWorktree(batchOf([scheduled(1)]), 'gauge'), undefined);
  });

  it('is the worktree of the attempt that started', () => {
    const started: Event = {
      type: 'step.started',
      at: '2026-10-15T12:00:00.000Z',
      ...ref(1),
      worktree,
    };
    assert.deepEqual(firstWorktree(batchOf([scheduled(1), started]), 'gauge'), worktree);
  });
});
