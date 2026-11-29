// The files of a commit for the uncovered-line check (ADR 0274), the shell, on a fake git
// (ADR 0021) that answers with git's own output, captured once from a real `ls-tree -z`.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFilesAt, sentBackByCellarman } from '../../src/checks/step-commits.ts';
import type { ScheduleRoute } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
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

// Which Gauger rounds the red proof may prove by passing (ADR 0474): only those the findings route
// of the Cellarman sent back, told by the step the route came from, never by the route alone.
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

  it("is false for a round a mutant step's findings route sent back", () => {
    assert.equal(sentBack({ from: 'mutants', why: 'findings' }), false);
  });

  it("is false for a round a Taster's findings route sent back", () => {
    assert.equal(sentBack({ from: 'taste-tests', why: 'findings' }), false);
  });

  it('is false for a round the red proof sent back by its failure', () => {
    assert.equal(sentBack({ from: 'implement', why: 'failed' }), false);
  });

  it('is true for a retry in a round the Cellarman sent back', () => {
    assert.equal(sentBack({ from: 'implement', why: 'findings' }, 'retry'), true);
  });

  it('is false for a retry in a round a mutant step sent back', () => {
    assert.equal(sentBack({ from: 'mutants', why: 'findings' }, 'retry'), false);
  });

  it('is true for an answer in a round the Cellarman sent back', () => {
    assert.equal(sentBack({ from: 'implement', why: 'findings' }, 'answer'), true);
  });

  it('is false for an answer in a round a mutant step sent back', () => {
    assert.equal(sentBack({ from: 'mutants', why: 'findings' }, 'answer'), false);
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
