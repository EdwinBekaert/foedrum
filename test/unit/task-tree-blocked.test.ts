import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Attempt } from '../../src/engine/fold.ts';
import { attemptStart } from '../../src/engine/task-tree.ts';
import { blockedIn, finishedIn, taskTreeBatch } from '../helpers/task-tree-batch.ts';

const repository = { repo: 'acme/app', base: 'origin/main' };

describe('attemptStart after a round blocked on findings (ADR 1798d)', () => {
  it('starts the proven step at the blocked round when it recorded a worktree', () => {
    const batch = taskTreeBatch([
      ['implement', finishedIn('implement', 1)],
      ['implement', blockedIn('implement', 2)],
    ]);
    assert.equal(
      attemptStart(batch, 'gauge', repository, true),
      'refs/heads/foedrum/b1/implement/2',
    );
  });

  it('starts the proven step at the task tree when the blocked round recorded no worktree', () => {
    const bare = { ...blockedIn('implement', 2), worktree: undefined } as unknown as Attempt;
    const batch = taskTreeBatch([
      ['implement', finishedIn('implement', 1)],
      ['implement', bare],
    ]);
    assert.equal(
      attemptStart(batch, 'gauge', repository, true),
      'refs/heads/foedrum/b1/implement/1',
    );
  });

  it('does not search the task tree own attempt for a blocked end, even one that resumed an earlier session', () => {
    // Attempt 2 is the task tree and carries a blocked end with a tip; it ran in attempt 1's
    // worktree. Searching it would start at attempt 1's branch instead of the task tree's.
    const first = finishedIn('implement', 1, {
      session: { id: 's1', agent: 'claude', worktree: 'work/implement/1' },
    });
    const tree = blockedIn('implement', 2, {
      worktree: undefined,
      session: { id: 's1', agent: 'claude', resumes: 's1', worktree: 'work/implement/1' },
    } as unknown as Partial<Attempt>);
    const batch = taskTreeBatch(
      [
        ['implement', first],
        ['implement', tree],
      ],
      { taskTree: { kind: 'attempt', stepId: 'implement', attempt: 2, repo: 'acme/app' } },
    );
    assert.equal(
      attemptStart(batch, 'gauge', repository, true),
      'refs/heads/foedrum/b1/implement/2',
    );
  });

  it('skips a later path entry that names no step and starts at the blocked round', () => {
    const batch = taskTreeBatch(
      [
        ['implement', finishedIn('implement', 1)],
        ['implement', blockedIn('implement', 2)],
      ],
      {
        path: [
          { stepId: 'implement', attempt: 1 },
          { stepId: 'implement', attempt: 2 },
          { stepId: 'gone', attempt: 1 },
        ],
      },
    );
    assert.equal(
      attemptStart(batch, 'gauge', repository, true),
      'refs/heads/foedrum/b1/implement/2',
    );
  });

  it('does not start the proven step at its own blocked round, which no tests guard read', () => {
    const batch = taskTreeBatch([
      ['implement', finishedIn('implement', 1)],
      ['gauge', blockedIn('gauge', 1)],
    ]);
    assert.equal(
      attemptStart(batch, 'gauge', repository, true),
      'refs/heads/foedrum/b1/implement/1',
    );
  });

  it('skips the proven step own blocked round and starts at the code round blocked before it', () => {
    const batch = taskTreeBatch([
      ['implement', finishedIn('implement', 1)],
      ['implement', blockedIn('implement', 2)],
      ['gauge', blockedIn('gauge', 1)],
    ]);
    assert.equal(
      attemptStart(batch, 'gauge', repository, true),
      'refs/heads/foedrum/b1/implement/2',
    );
  });
});
