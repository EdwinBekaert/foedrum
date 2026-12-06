// The worktree of a step's first attempt that started (`firstWorktree`): an attempt only scheduled
// has none yet, so it is passed over. The guard reads the step's commits and the test map it
// committed in the clone the worktrees were added to, on git's answers recorded once in
// test/fixtures/git/tests-guard/ (ADR 0556).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { firstWorktree } from '../../src/checks/step-commits.ts';
import type { Event } from '../../src/schemas/events.ts';
import { guardOnRecording } from '../helpers/recorded-guard-git.ts';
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

describe("the guard reads the proven step's commits and map in the clone (#210)", () => {
  it('the guard reads the test map the proven step committed, in the clone (ADR 0274)', async () => {
    // An import line, which only the map's rule keeps; a guard by test lines would let it change.
    const { ending, outsideClone } = await guardOnRecording('import-edited', 'gauged');
    assert.deepEqual(ending, {
      kind: 'failed',
      retryable: true,
      reason:
        "the guard testsUnchanged: the attempt changed or removed a line of the tests of step gauge, add.test.mjs: import { add } from './add.mjs';",
    });
    assert.deepEqual(outsideClone, []);
  });
});
