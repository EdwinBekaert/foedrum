// The files of a commit for the uncovered-line check (ADR 0274), the shell, on a fake git that
// answers with git's own output, captured once from a real `ls-tree -z`.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFilesAt, sentBackByCellarman, stepCommits } from '../../src/checks/step-commits.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event, ScheduleRoute } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { attemptOf, batchOf } from '../helpers/rewind-events.ts';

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

// Which Gauger rounds the red proof may prove by passing (ADR 0528): those a findings
// route sent back, whichever step it came from; a failed route's round is proven red.
describe('sentBackByCellarman (ADR 0474)', () => {
  const cellarman = (stepId: string) => stepId === 'implement';
  const asking: StepOutcome = {
    kind: 'needs_input',
    questions: [
      { q: 'Which flag?', options: ['--json', '--text'], recommended: '--json', whyBlocking: 'x' },
    ],
  };
  const failed: StepOutcome = { kind: 'failed', retryable: true, reason: 'claude crashed' };
  /**
   * The gauge step's attempt 2, which `route` sent back, and the attempt 3 that follows it when
   * `then` says how: a retry of attempt 2 after it failed, or an answer to its questions.
   */
  const sentBack = (route: ScheduleRoute | undefined, then?: 'retry' | 'answer') => {
    const ends = then === 'retry' ? failed : then === 'answer' ? asking : undefined;
    const second = attemptOf('gauge', 2, route === undefined ? {} : { route }, ends);
    const third =
      then === undefined
        ? []
        : attemptOf('gauge', 3, then === 'retry' ? { retry: true } : { answered: true });
    const batch = batchOf([...attemptOf('gauge', 1), ...second, ...third]);
    return sentBackByCellarman(batch, 'gauge', then === undefined ? 2 : 3, cellarman);
  };

  it("is true for a round the Cellarman's findings route sent back", () => {
    assert.equal(sentBack({ from: 'implement', why: 'findings' }), true);
  });

  it('is false for an attempt no route scheduled', () => {
    assert.equal(sentBack(undefined), false);
  });

  it("is true for a round a mutant step's findings route sent back", () => {
    assert.equal(sentBack({ from: 'mutants', why: 'findings' }), true);
  });

  it("is true for a round a Taster's findings route sent back", () => {
    assert.equal(sentBack({ from: 'taste-tests', why: 'findings' }), true);
  });

  it('is false for a round the red proof sent back by its failure: regression test', () => {
    assert.equal(sentBack({ from: 'red', why: 'failed' }), false);
  });

  it('is false for a round the failed route of a mutant step sent back: regression test', () => {
    assert.equal(sentBack({ from: 'mutants', why: 'failed' }), false);
  });

  it("is true for a round the Cellarman's failed route, the guard's hand-over, sent back (ADR 0528)", () => {
    assert.equal(sentBack({ from: 'implement', why: 'failed' }), true);
  });

  it("is true for a retry in a round the Cellarman's failed route sent back (ADR 0528)", () => {
    assert.equal(sentBack({ from: 'implement', why: 'failed' }, 'retry'), true);
  });

  it("is true for an answer in a round the Cellarman's failed route sent back (ADR 0528)", () => {
    assert.equal(sentBack({ from: 'implement', why: 'failed' }, 'answer'), true);
  });

  it('is false for a retry in a round the red proof sent back by its failure: regression test', () => {
    assert.equal(sentBack({ from: 'red', why: 'failed' }, 'retry'), false);
  });

  it('is true for a retry in a round the Cellarman sent back', () => {
    assert.equal(sentBack({ from: 'implement', why: 'findings' }, 'retry'), true);
  });

  it('is true for a retry in a round a mutant step sent back', () => {
    assert.equal(sentBack({ from: 'mutants', why: 'findings' }, 'retry'), true);
  });

  it('is true for an answer in a round the Cellarman sent back', () => {
    assert.equal(sentBack({ from: 'implement', why: 'findings' }, 'answer'), true);
  });

  it('is true for an answer in a round a mutant step sent back', () => {
    assert.equal(sentBack({ from: 'mutants', why: 'findings' }, 'answer'), true);
  });

  it('is false for an answer in a round no route scheduled', () => {
    assert.equal(sentBack(undefined, 'answer'), false);
  });
});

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
    eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
    recipeChosenBy.label({ batchId: '12-1', recipe: 'nip', reason: 'l' }),
  ];
  const ids = (attempt: number) => ({ batchId: '12-1', stepId: 'gauge', attempt });
  const session = {
    id: 'gauge-session',
    agent: 'claude_sub',
    worktree: '/work/acme.api/attempts/12-1/gauge/1',
  };
  /** The worktree of an attempt of the gauge step that started at `commit`, on its own branch. */
  const worktreeOf = (attempt: number, commit: string) => ({
    repo: 'acme/api',
    path: `/work/acme.api/attempts/12-1/gauge/${attempt}`,
    branch: `foedrum/12-1/gauge/${attempt}`,
    commit,
  });
  const succeeded: StepOutcome = { kind: 'succeeded', output: null };
  const commitsOf = (events: Event[]) => {
    const batch = fold([...ordered, ...events]).batches.get('12-1');
    assert.ok(batch);
    return stepCommits(batch, 'gauge');
  };

  it('ends at the tip the attempt that succeeded recorded, never at its branch, which the cleanup removes', () => {
    const commits = commitsOf([
      eventBuilders['step.scheduled']({ ...ids(1), deadlineAt }),
      eventBuilders['step.started']({ at, ...ids(1), worktree: worktreeOf(1, START) }),
      eventBuilders['step.finished']({ at, ...ids(1), outcome: succeeded, tip: FIRST_TIP }),
    ]);
    assert.deepEqual(commits, { from: START, to: FIRST_TIP });
  });

  it('ends at the tip of the latest attempt that succeeded, from where the first started', () => {
    const commits = commitsOf([
      eventBuilders['step.scheduled']({ ...ids(1), deadlineAt }),
      eventBuilders['step.started']({ at, ...ids(1), worktree: worktreeOf(1, START) }),
      eventBuilders['step.finished']({ at, ...ids(1), outcome: succeeded, tip: FIRST_TIP }),
      eventBuilders['step.scheduled']({ ...ids(2), deadlineAt }),
      eventBuilders['step.started']({ at, ...ids(2), worktree: worktreeOf(2, FIRST_TIP) }),
      eventBuilders['step.finished']({ at, ...ids(2), outcome: succeeded, tip: SECOND_TIP }),
    ]);
    assert.deepEqual(commits, { from: START, to: SECOND_TIP });
  });

  it('ends at the tip of the latest attempt that succeeded, not of a later one that failed', () => {
    const commits = commitsOf([
      eventBuilders['step.scheduled']({ ...ids(1), deadlineAt }),
      eventBuilders['step.started']({ at, ...ids(1), worktree: worktreeOf(1, START) }),
      eventBuilders['step.finished']({ at, ...ids(1), outcome: succeeded, tip: FIRST_TIP }),
      eventBuilders['step.scheduled']({ ...ids(2), deadlineAt }),
      eventBuilders['step.started']({ at, ...ids(2), worktree: worktreeOf(2, FIRST_TIP) }),
      eventBuilders['step.finished']({
        at,
        ...ids(2),
        outcome: { kind: 'failed', retryable: false, reason: 'tests fail' },
      }),
    ]);
    assert.deepEqual(commits, { from: START, to: FIRST_TIP });
  });

  it('ends at the tip the resuming attempt recorded when it finished the session of a crashed one', () => {
    const commits = commitsOf([
      eventBuilders['step.scheduled']({ ...ids(1), deadlineAt }),
      eventBuilders['step.started']({ at, ...ids(1), session, worktree: worktreeOf(1, START) }),
      eventBuilders['step.finished']({
        at,
        ...ids(1),
        outcome: { kind: 'failed', retryable: true, reason: 'claude crashed' },
      }),
      eventBuilders['step.scheduled']({ ...ids(2), deadlineAt, retry: true }),
      // No worktree of its own: it ran in the first attempt's.
      eventBuilders['step.started']({
        at,
        ...ids(2),
        session: { ...session, resumes: session.id },
      }),
      eventBuilders['step.finished']({ at, ...ids(2), outcome: succeeded, tip: SECOND_TIP }),
    ]);
    assert.deepEqual(commits, { from: START, to: SECOND_TIP });
  });

  it('has no commits for a step none of whose attempts succeeded (regression test)', () => {
    const failed = eventBuilders['step.finished']({
      at,
      ...ids(1),
      outcome: { kind: 'failed', retryable: false, reason: 'tests fail' },
    });
    assert.equal(
      commitsOf([
        eventBuilders['step.scheduled']({ ...ids(1), deadlineAt }),
        eventBuilders['step.started']({ at, ...ids(1), worktree: worktreeOf(1, START) }),
        failed,
      ]),
      undefined,
    );
  });

  it('ends where a later rewind put the batch, back past the tip of its latest success', () => {
    const commits = commitsOf([
      eventBuilders['step.scheduled']({ ...ids(1), deadlineAt }),
      eventBuilders['step.started']({ at, ...ids(1), worktree: worktreeOf(1, START) }),
      eventBuilders['step.finished']({ at, ...ids(1), outcome: succeeded, tip: FIRST_TIP }),
      eventBuilders['step.scheduled']({ ...ids(2), deadlineAt }),
      eventBuilders['step.started']({ at, ...ids(2), worktree: worktreeOf(2, FIRST_TIP) }),
      eventBuilders['step.finished']({ at, ...ids(2), outcome: succeeded, tip: SECOND_TIP }),
      // The next step, whose attempt the person rewinds to.
      eventBuilders['step.scheduled']({
        batchId: '12-1',
        stepId: 'implement',
        attempt: 1,
        deadlineAt,
      }),
      // A person's rewind of the batch to the next step, its tree at the first tip.
      eventBuilders['batch.rewound']({
        batchId: '12-1',
        toStepId: 'implement',
        by: 'maintainer',
        via: 'terminal',
        shas: { 'Acme/API': FIRST_TIP },
      }),
    ]);
    assert.deepEqual(commits, { from: START, to: FIRST_TIP });
  });

  it('ends at the tip of a success after the rewind, which ran from where it put the batch (regression test)', () => {
    const commits = commitsOf([
      eventBuilders['step.scheduled']({ ...ids(1), deadlineAt }),
      eventBuilders['step.started']({ at, ...ids(1), worktree: worktreeOf(1, START) }),
      eventBuilders['step.finished']({ at, ...ids(1), outcome: succeeded, tip: SECOND_TIP }),
      eventBuilders['batch.rewound']({
        batchId: '12-1',
        toStepId: 'gauge',
        by: 'maintainer',
        via: 'terminal',
        shas: { 'Acme/API': START },
      }),
      eventBuilders['step.scheduled']({ ...ids(2), deadlineAt }),
      eventBuilders['step.started']({ at, ...ids(2), worktree: worktreeOf(2, START) }),
      eventBuilders['step.finished']({ at, ...ids(2), outcome: succeeded, tip: FIRST_TIP }),
    ]);
    assert.deepEqual(commits, { from: START, to: FIRST_TIP });
  });
});
