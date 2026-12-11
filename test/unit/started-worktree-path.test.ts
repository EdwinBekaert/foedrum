// The folder a started attempt runs in, which a blend that found nothing to change is checked in
// for a change (#316): its own worktree's, a resumed attempt's its session's, none before it started.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { startedWorktreePath } from '../../src/engine/base-merge.ts';
import type { Attempt } from '../../src/engine/fold.ts';
import { FAKE_COMMIT } from '../helpers/fake-worktrees.ts';

const started = (more: Partial<Extract<Attempt, { phase: 'started' }>>): Attempt => ({
  phase: 'started',
  attempt: 1,
  deadlineAt: '2026-10-15T13:00:00.000Z',
  startedAt: '2026-10-15T12:00:00.000Z',
  ...more,
});
const own = { repo: 'acme/app', path: '/work/own', branch: 'brew/own', commit: FAKE_COMMIT };
const session = { id: 's1', agent: 'blender', resumes: 's0', worktree: '/work/session' };

describe('the folder a started attempt runs in (#316)', () => {
  it('is its own worktree, though its session names another', () => {
    assert.equal(startedWorktreePath(started({ worktree: own, session })), '/work/own');
  });

  it('is the session folder of a resumed attempt, which has no worktree of its own', () => {
    assert.equal(startedWorktreePath(started({ session })), '/work/session');
  });

  it('is none before the attempt started', () => {
    const scheduled: Attempt = {
      phase: 'scheduled',
      attempt: 1,
      deadlineAt: '2026-10-15T13:00:00.000Z',
    };
    assert.equal(startedWorktreePath(scheduled), undefined);
    assert.equal(startedWorktreePath(undefined), undefined);
  });
});
