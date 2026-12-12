import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Attempt, Batch, Step } from '../../src/engine/fold.ts';
import { attemptStart } from '../../src/engine/task-tree.ts';

const repository = { repo: 'acme/app', base: 'origin/main' };
const sha = 'd'.repeat(40);

const finished = (attempt: number, more: Partial<Attempt> = {}): Attempt =>
  ({
    phase: 'finished',
    finishedAt: '2026-10-15T12:00:00.000Z',
    startedAt: '2026-10-15T12:00:00.000Z',
    attempt,
    deadlineAt: '2026-11-08T12:00:00.000Z',
    worktree: {
      repo: 'acme/app',
      path: `work/implement/${attempt}`,
      branch: `foedrum/b1/implement/${attempt}`,
      commit: sha,
    },
    outcome: { kind: 'succeeded', output: null },
    ...more,
  }) as Attempt;

const stepOf = (attempts: readonly Attempt[]): Step => ({
  id: 'implement',
  attempts: new Map(attempts.map((each) => [each.attempt, each])),
  inputs: [],
});

const batchOf = (attempts: readonly Attempt[], more: Partial<Batch> = {}): Batch => ({
  id: 'b1',
  issue: 1,
  lane: { kind: 'brewing' },
  steps: new Map([['implement', stepOf(attempts)]]),
  rewinds: [],
  taskTree: { kind: 'attempt', stepId: 'implement', attempt: 1, repo: 'acme/app' },
  path: attempts.map(({ attempt }) => ({ stepId: 'implement', attempt })),
  ...more,
});

const blocked = (attempt: number, more: Partial<Attempt> = {}): Attempt =>
  finished(attempt, {
    outcome: { kind: 'failed', retryable: false, reason: 'blocked (findings): a test is wrong' },
    tip: 'e'.repeat(40),
    ...more,
  });

describe('attemptStart after a round blocked on findings that left no worktree (ADR 1798d)', () => {
  it('starts the proven step at the blocked round when it recorded a worktree', () => {
    const batch = batchOf([finished(1), blocked(2)]);
    assert.equal(
      attemptStart(batch, 'gauge', repository, true),
      'refs/heads/foedrum/b1/implement/2',
    );
  });

  it('starts the proven step at the task tree when the blocked round recorded no worktree', () => {
    const bare = { ...blocked(2), worktree: undefined } as unknown as Attempt;
    const batch = batchOf([finished(1), bare]);
    assert.equal(
      attemptStart(batch, 'gauge', repository, true),
      'refs/heads/foedrum/b1/implement/1',
    );
  });

  it('does not search the task tree own attempt for a blocked end, even one that resumed an earlier session', () => {
    // Attempt 2 is the task tree and carries a blocked end with a tip; it ran in attempt 1's
    // worktree. Searching it would start at attempt 1's branch instead of the task tree's.
    const first = finished(1, {
      session: { id: 's1', agent: 'claude', worktree: 'work/implement/1' },
    });
    const tree = blocked(2, {
      worktree: undefined,
      session: { id: 's1', agent: 'claude', resumes: 's1', worktree: 'work/implement/1' },
    } as unknown as Partial<Attempt>);
    const batch = batchOf([first, tree], {
      taskTree: { kind: 'attempt', stepId: 'implement', attempt: 2, repo: 'acme/app' },
    });
    assert.equal(
      attemptStart(batch, 'gauge', repository, true),
      'refs/heads/foedrum/b1/implement/2',
    );
  });

  it('skips a later path entry that names no step and starts at the blocked round', () => {
    const batch = batchOf([finished(1), blocked(2)], {
      path: [
        { stepId: 'implement', attempt: 1 },
        { stepId: 'implement', attempt: 2 },
        { stepId: 'gone', attempt: 1 },
      ],
    });
    assert.equal(
      attemptStart(batch, 'gauge', repository, true),
      'refs/heads/foedrum/b1/implement/2',
    );
  });
});
