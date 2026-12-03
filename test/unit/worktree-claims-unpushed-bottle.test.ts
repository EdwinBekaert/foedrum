// The task tree of an ended batch whose push left nothing on the remote, because the branch was
// another's or the remote refused the push, stays kept as unpushed (ADR 0507, ADR 0084).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { type Attempt, type Batch, emptyState, type State } from '../../src/engine/fold.ts';
import { worktreeClaims } from '../../src/engine/worktree-claims.ts';

const BASE = 'b'.repeat(40);
const TIP = 'c'.repeat(40);
const tree = 'refs/heads/foedrum/12-1/brew/1';

const finished: Attempt = {
  phase: 'finished',
  finishedAt: '2026-10-15T12:00:00.000Z',
  startedAt: '2026-10-15T12:00:00.000Z',
  attempt: 1,
  deadlineAt: '2026-10-15T00:00:00.000Z',
  worktree: {
    repo: 'acme/app',
    path: '/work/acme.app/attempts/12-1/brew/1',
    branch: 'foedrum/12-1/brew/1',
    commit: BASE,
  },
  outcome: { kind: 'succeeded', output: {} },
};

const ended = (push: Record<string, unknown>): State => {
  const batch: Batch = {
    id: '12-1',
    issue: 1,
    lane: { kind: 'cancelled', by: 'me', via: 'terminal' },
    steps: new Map([['brew', { id: 'brew', inputs: [], attempts: new Map([[1, finished]]) }]]),
    rewinds: [],
    starts: { 'acme/app': { commit: BASE, succeeded: true } },
    taskTree: { kind: 'attempt', stepId: 'brew', attempt: 1, repo: 'acme/app' },
  };
  return {
    ...emptyState,
    effects: new Map([
      [
        effectKey.encode({ batchId: '12-1', effect: 'push' }),
        { branch: 'foedrum/acme.brewery/12-1/acme.app', commit: TIP, from: tree, ...push },
      ],
    ]),
    batches: new Map([['12-1', batch]]),
  };
};

describe('worktreeClaims: a first push that left nothing on the remote (ADR 0507)', () => {
  it('leaves the task tree out of the unpushed when the push went', () => {
    assert.deepEqual(worktreeClaims(ended({}), []).unpushed, new Map());
  });

  it("names the task tree when the push found the branch another's", () => {
    const held = {
      held: { tip: 'd'.repeat(40), pullRequest: 'https://github.com/acme/app/pull/8' },
    };
    assert.deepEqual(
      worktreeClaims(ended(held), []).unpushed,
      new Map([['foedrum/12-1/brew/1', BASE]]),
    );
  });

  it('names the task tree when the remote refused the push', () => {
    const rejected = {
      rejected: '! [remote rejected] cccc -> foedrum/x (pre-receive hook declined)',
    };
    assert.deepEqual(
      worktreeClaims(ended(rejected), []).unpushed,
      new Map([['foedrum/12-1/brew/1', BASE]]),
    );
  });
});
