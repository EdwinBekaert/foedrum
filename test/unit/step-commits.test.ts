// The files of a commit for the uncovered-line check (ADR 0274), the shell, on a fake git
// (ADR 0021) that answers with git's own output, captured once from a real `ls-tree -z`.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { readFilesAt, sentBackByCellarman } from '../../src/checks/step-commits.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event, ScheduleRoute } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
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

// Which Gauger rounds the red proof may prove by passing (ADR 0474): only those the findings route
// of the Cellarman sent back, told by the step the route came from, never by the route alone.
describe('sentBackByCellarman (ADR 0474)', () => {
  const deadlineAt = '2026-10-18T12:30:00.000Z';
  const at = '2026-10-15T12:00:00.000Z';
  const ordered: Event[] = [
    { type: 'batch.ordered', batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt },
    {
      type: 'batch.recipe_chosen',
      batchId: '12-1',
      recipe: 'deep-brew',
      reason: 'l',
      source: 'label',
    },
  ];
  const gauge = (attempt: number) => ({ batchId: '12-1', stepId: 'gauge', attempt });
  const started = (attempt: number): Event => ({
    type: 'step.started',
    at,
    ...gauge(attempt),
    worktree: {
      repo: 'acme/api',
      path: join('/work', 'gauge', String(attempt)),
      branch: `foedrum/12-1/gauge/${attempt}`,
      commit: 'a'.repeat(40),
    },
  });
  const finished = (attempt: number, outcome: StepOutcome): Event => ({
    type: 'step.finished',
    at,
    ...gauge(attempt),
    outcome,
  });
  const first: Event[] = [
    { type: 'step.scheduled', ...gauge(1), deadlineAt },
    started(1),
    finished(1, { kind: 'succeeded', output: null }),
  ];
  const cellarman = (stepId: string) => stepId === 'implement';
  /** The gauge step's attempt 2, which `route` sent back, with a retry of it (attempt 3) when asked. */
  const sentBack = (route: ScheduleRoute | undefined, retried = false) => {
    const second: Event[] = [
      {
        type: 'step.scheduled',
        ...gauge(2),
        deadlineAt,
        ...(route === undefined ? {} : { route }),
      },
      started(2),
    ];
    const retry: Event[] = [
      finished(2, { kind: 'failed', retryable: true, reason: 'claude crashed' }),
      { type: 'step.scheduled', ...gauge(3), deadlineAt, retry: true },
    ];
    const events = [...ordered, ...first, ...second, ...(retried ? retry : [])];
    const batch = fold(events).batches.get('12-1');
    assert.ok(batch !== undefined, 'the batch folds');
    return sentBackByCellarman(batch, 'gauge', retried ? 3 : 2, cellarman);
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
    assert.equal(sentBack({ from: 'implement', why: 'findings' }, true), true);
  });

  it('is false for a retry in a round a mutant step sent back', () => {
    assert.equal(sentBack({ from: 'mutants', why: 'findings' }, true), false);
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
