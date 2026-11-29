// The files of a commit for the uncovered-line check (ADR 0274), the shell, on a fake git
// (ADR 0021) that answers with git's own output, captured once from a real `ls-tree -z`.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFilesAt, stepCommits } from '../../src/checks/step-commits.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';

const TIP = 'e'.repeat(40);
const clone = '/work/acme.app/clone';

/** git 2.56's `ls-tree -r -z --name-only` of a commit of README.md, legacy/old.ts and legacy/deep/a b.ts. */
const LS_TREE = 'README.md\0legacy/deep/a b.ts\0legacy/old.ts\0';

const answering = (result: GitResult) => {
  const calls: { cwd: string; args: readonly string[] }[] = [];
  const git: Git = async (cwd, args) => {
    calls.push({ cwd, args });
    return result;
  };
  return { git, calls };
};

describe('readFilesAt (ADR 0274)', () => {
  it('lists every file of a commit, those in folders by their whole path: regression test', async () => {
    const { git, calls } = answering({ code: 0, stdout: LS_TREE, stderr: '' });
    assert.deepEqual(await readFilesAt(git, clone, TIP), {
      files: ['README.md', 'legacy/deep/a b.ts', 'legacy/old.ts'],
    });
    assert.deepEqual(calls, [
      { cwd: clone, args: ['ls-tree', '-r', '-z', '--name-only', TIP, '--'] },
    ]);
  });

  it("fails with git's last line when ls-tree does (regression test)", async () => {
    const { git } = answering({
      code: 128,
      stdout: '',
      stderr: `error: object ${TIP} not found\nfatal: not a tree object\n`,
    });
    assert.deepEqual(await readFilesAt(git, clone, TIP), { error: 'fatal: not a tree object' });
  });
});

describe('stepCommits (ADR 0478)', () => {
  const START = 'a'.repeat(40);
  const FIRST_TIP = 'b'.repeat(40);
  const SECOND_TIP = 'c'.repeat(40);
  const deadlineAt = '2026-10-18T12:30:00.000Z';
  const at = '2026-10-15T12:00:00.000Z';
  const ordered: Event[] = [
    { type: 'batch.ordered', batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt },
    { type: 'batch.recipe_chosen', batchId: '12-1', recipe: 'nip', reason: 'l', source: 'label' },
  ];
  const ids = (attempt: number) => ({ batchId: '12-1', stepId: 'gauge', attempt });
  const scheduled = (attempt: number, retry = false): Event => ({
    type: 'step.scheduled',
    ...ids(attempt),
    deadlineAt,
    ...(retry ? { retry: true } : {}),
  });
  const session = { id: 'gauge-session', worktree: '/work/acme.api/attempts/12-1/gauge/1' };
  /** An attempt of the gauge step that started at `commit`, in the worktree on its own branch. */
  const started = (attempt: number, commit: string, ran?: typeof session): Event => ({
    type: 'step.started',
    at,
    ...ids(attempt),
    ...(ran === undefined ? {} : { session: ran }),
    worktree: {
      repo: 'acme/api',
      path: `/work/acme.api/attempts/12-1/gauge/${attempt}`,
      branch: `foedrum/12-1/gauge/${attempt}`,
      commit,
    },
  });
  const succeeded = (attempt: number, tip: string): Event => ({
    type: 'step.finished',
    at,
    ...ids(attempt),
    outcome: { kind: 'succeeded', output: null },
    tip,
  });
  const commitsOf = (events: Event[]) => {
    const batch = fold([...ordered, ...events]).batches.get('12-1');
    assert.ok(batch);
    return stepCommits(batch, 'gauge');
  };

  it('ends at the tip the attempt that succeeded recorded, never at its branch, which the cleanup removes', () => {
    const commits = commitsOf([scheduled(1), started(1, START), succeeded(1, FIRST_TIP)]);
    assert.deepEqual(commits, { from: START, to: FIRST_TIP });
  });

  it('ends at the tip of the latest attempt that succeeded, from where the first started', () => {
    const commits = commitsOf([
      scheduled(1),
      started(1, START),
      succeeded(1, FIRST_TIP),
      scheduled(2),
      started(2, FIRST_TIP),
      succeeded(2, SECOND_TIP),
    ]);
    assert.deepEqual(commits, { from: START, to: SECOND_TIP });
  });

  it('ends at the tip of the latest attempt that succeeded, not of a later one that failed', () => {
    const commits = commitsOf([
      scheduled(1),
      started(1, START),
      succeeded(1, FIRST_TIP),
      scheduled(2),
      started(2, FIRST_TIP),
      {
        type: 'step.finished',
        at,
        ...ids(2),
        outcome: { kind: 'failed', retryable: false, reason: 'tests fail' },
      },
    ]);
    assert.deepEqual(commits, { from: START, to: FIRST_TIP });
  });

  it('ends at the tip the resuming attempt recorded when it finished the session of a crashed one', () => {
    const commits = commitsOf([
      scheduled(1),
      started(1, START, session),
      {
        type: 'step.finished',
        at,
        ...ids(1),
        outcome: { kind: 'failed', retryable: true, reason: 'claude crashed' },
      },
      scheduled(2, true),
      // No worktree of its own: it ran in the first attempt's (ADR 0117).
      { type: 'step.started', at, ...ids(2), session: { ...session, resumes: session.id } },
      succeeded(2, SECOND_TIP),
    ]);
    assert.deepEqual(commits, { from: START, to: SECOND_TIP });
  });

  it('has no commits for a step none of whose attempts succeeded (regression test)', () => {
    const failed: Event = {
      type: 'step.finished',
      at,
      ...ids(1),
      outcome: { kind: 'failed', retryable: false, reason: 'tests fail' },
    };
    assert.equal(commitsOf([scheduled(1), started(1, START), failed]), undefined);
  });
});
