// The attempt worktree manager and changedPaths on git's own output (ADR 0029, ADR 1456): each on a
// git that answers with what git answered it once in real repositories
// (test/fixtures/git/attempt-worktrees/), and writes and removes the worktree files git did, so the
// lines and files the shell reads are the ones git makes, not ones written by hand. No process
// starts (ADR 0021).

import assert from 'node:assert/strict';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { before, describe, it } from 'node:test';
import { changedPaths } from '../../src/workspace/attempt-commits-git.ts';
import type { AttemptRef, Claims } from '../../src/workspace/attempt-worktrees.ts';
import { openAttemptWorktrees } from '../../src/workspace/attempt-worktrees-git.ts';
import type { Git } from '../../src/workspace/git.ts';
import { suiteFolders } from '../helpers/attempt-worktrees.ts';
import { gitOnRecording } from '../helpers/recorded-worktree-git.ts';

const attempt = (batchId: string, stepId = 'implement'): AttemptRef => ({
  batchId,
  stepId,
  attempt: 1,
});
const claims = (batches: Record<string, 'live' | 'ended'>): Claims => ({
  batches: new Map(Object.entries(batches)),
  leased: [],
});

const open = (git: Git, path: (recorded: string) => string, clone = '/work/user') =>
  openAttemptWorktrees({
    git,
    workRoot: path('/work/foedrum'),
    repo: 'acme/app',
    clone: path(clone),
    own: { url: path('/work/origin.git'), root: path('/work/foedrum/git-dirs') },
  });

// The calls that change a repository, other than a fetch: what the manager may change in a clone.
const changes = (sent: string[][]): string[][] =>
  sent
    .map(([, ...args]) => args)
    .filter(([command, sub]) =>
      command === 'worktree' ? sub !== 'list' : ['update-ref', 'config'].includes(command ?? ''),
    );

const records = (path: string): string[] => (existsSync(path) ? readdirSync(path).sort() : []);

// One recorded sequence: its cases run in order, each after the one before it, as the recording did.
describe("the attempt worktree manager on git's recorded answers in the user's clone", () => {
  const nextFolder = suiteFolders('recorded-worktrees');
  let recorded: ReturnType<typeof gitOnRecording>;
  let worktrees: ReturnType<typeof open>;
  before(() => {
    recorded = gitOnRecording('attempt-worktrees/lifecycle', nextFolder());
    worktrees = open(recorded.git, recorded.path);
  });

  it('gives each new attempt a worktree on its own branch, at the commit git resolved the base to', async () => {
    const first = await worktrees.create(attempt('12-1'), 'origin/main');
    const second = await worktrees.create(attempt('12-1', 'review'), first.commit);

    assert.deepEqual(first, {
      path: recorded.path('/work/foedrum/acme.app/attempts/12-1/implement/1'),
      branch: 'foedrum/12-1/implement/1',
      commit: recorded.commits.main,
    });
    assert.deepEqual(second, {
      path: recorded.path('/work/foedrum/acme.app/attempts/12-1/review/1'),
      branch: 'foedrum/12-1/review/1',
      commit: recorded.commits.main,
    });
  });

  it("reads the commit the attempt's branch is at once its step committed (ADR 0478)", async () => {
    assert.notEqual(recorded.commits.brewed, recorded.commits.main);
    assert.equal(await worktrees.tip(attempt('12-1')), recorded.commits.brewed);
  });

  it("checks a Brewery order's attempt out detached at its base, and gives it back as it is (ADR 0301)", async () => {
    const made = await worktrees.checkout(attempt('12-1', 'plan'), 'app', {
      kind: 'new',
      base: 'origin/main',
    });

    assert.deepEqual(made, {
      path: recorded.path('/work/foedrum/brewery-orders/12-1/plan/1/app'),
      commit: recorded.commits.main,
    });
    const back = await worktrees.checkout(attempt('12-1', 'plan'), 'app', {
      kind: 'resume',
      commit: made.commit,
    });
    assert.deepEqual(back, made);
  });

  it("removes the ended batch's worktrees, branches, checkout and folders, and changes nothing else in the clone", async () => {
    const report = await worktrees.clean(claims({ '12-1': 'ended' }), { batchId: '12-1' });

    assert.deepEqual(report, {
      done: [
        'removed worktree 12-1/implement/1',
        'deleted branch foedrum/12-1/implement/1',
        'removed worktree 12-1/review/1',
        'deleted branch foedrum/12-1/review/1',
        'removed batch folder 12-1',
        'removed checkout 12-1/plan/1/app',
        'removed Brewery order folder 12-1',
      ],
      kept: [],
      failed: [],
    });
    assert.deepEqual(records(recorded.path('/work/user/.git/worktrees')), ['mine']);
    assert.deepEqual(readdirSync(worktrees.root), []);
    assert.equal(existsSync(recorded.path('/work/foedrum/brewery-orders/12-1')), false);
    assert.deepEqual(recorded.unanswered(), []);
    assert.deepEqual(recorded.unused(), []);
    // Every call ran in the user's clone, and changed only Foedrum's own worktrees and branches.
    assert.deepEqual(
      recorded.sent().filter(([cwd]) => cwd !== '/work/user'),
      [],
    );
    const { main = '', brewed = '' } = recorded.commits;
    const at = (inside: string) => `/work/foedrum/${inside}`;
    assert.deepEqual(changes(recorded.sent()), [
      [
        'worktree',
        'add',
        '-b',
        'foedrum/12-1/implement/1',
        '--',
        at('acme.app/attempts/12-1/implement/1'),
        main,
      ],
      [
        'worktree',
        'add',
        '-b',
        'foedrum/12-1/review/1',
        '--',
        at('acme.app/attempts/12-1/review/1'),
        main,
      ],
      ['worktree', 'add', '--detach', '--', at('brewery-orders/12-1/plan/1/app'), main],
      ['worktree', 'remove', at('acme.app/attempts/12-1/implement/1')],
      ['update-ref', '-d', 'refs/heads/foedrum/12-1/implement/1', brewed],
      ['config', '--remove-section', 'branch.foedrum/12-1/implement/1'],
      ['worktree', 'remove', at('acme.app/attempts/12-1/review/1')],
      ['update-ref', '-d', 'refs/heads/foedrum/12-1/review/1', main],
      ['config', '--remove-section', 'branch.foedrum/12-1/review/1'],
      ['worktree', 'remove', at('brewery-orders/12-1/plan/1/app')],
    ]);
  });
});

describe("the attempt worktree manager's repair on git's recorded answers after a crash", () => {
  const nextFolder = suiteFolders('recorded-repair');

  it('finishes a removal that stopped part-way, removes the worktree of a batch it does not know but keeps its branch, and keeps a live one', async () => {
    const recorded = gitOnRecording('attempt-worktrees/repair', nextFolder());
    const worktrees = open(recorded.git, recorded.path);
    const halfRemoved = await worktrees.create(attempt('12-1'), 'origin/main');
    // 14-1 never got recorded (the engine died before its batch.ordered was pushed).
    await worktrees.create(attempt('14-1'), 'origin/main');
    const kept = await worktrees.create(attempt('13-1'), 'origin/main');
    // git worktree remove deletes the .git file first; a kill after that leaves the rest.
    rmSync(join(halfRemoved.path, '.git'));

    const report = await worktrees.clean(claims({ '12-1': 'ended', '13-1': 'live' }));

    assert.deepEqual(report, {
      done: [
        'finished removing worktree 12-1/implement/1: its .git file was gone',
        'deleted branch foedrum/12-1/implement/1',
        'removed worktree 14-1/implement/1',
        'removed batch folder 12-1',
        'removed batch folder 14-1',
      ],
      kept: ['kept branch foedrum/14-1/implement/1: no batch 14-1 in this Brewery'],
      failed: [],
    });
    assert.equal(existsSync(halfRemoved.path), false);
    assert.ok(existsSync(join(kept.path, '.git')));
    assert.deepEqual(records(recorded.path('/work/user/.git/worktrees')), ['12', 'mine']);
    assert.deepEqual(readdirSync(worktrees.root), ['13-1']);
    assert.deepEqual(recorded.unanswered(), []);
    assert.deepEqual(recorded.unused(), []);
  });
});

describe("the attempt worktree manager on git's recorded answers in a managed bare clone (ADR 0012)", () => {
  const nextFolder = suiteFolders('recorded-managed');

  it('makes and cleans the worktree of an attempt in a clone git lists as bare', async () => {
    const recorded = gitOnRecording('attempt-worktrees/managed', nextFolder());
    const clone = '/work/foedrum/acme.app/clone.git';
    const worktrees = open(recorded.git, recorded.path, clone);

    const made = await worktrees.create(attempt('12-1'), 'origin/main');
    const report = await worktrees.clean(claims({ '12-1': 'ended' }));

    assert.equal(made.commit, recorded.commits.main);
    assert.deepEqual(report, {
      done: [
        'removed worktree 12-1/implement/1',
        'deleted branch foedrum/12-1/implement/1',
        'removed batch folder 12-1',
      ],
      kept: [],
      failed: [],
    });
    assert.deepEqual(readdirSync(worktrees.root), []);
    assert.deepEqual(recorded.unanswered(), []);
    assert.deepEqual(recorded.unused(), []);
    assert.deepEqual(
      recorded.sent().filter(([cwd]) => cwd !== clone),
      [],
    );
  });
});

describe("changedPaths on git's recorded diff (ADR 0381)", () => {
  const nextFolder = suiteFolders('recorded-changed-paths');

  it('lists the paths the commits after the start added, changed or renamed to, never a deleted one', async () => {
    const recorded = gitOnRecording('attempt-worktrees/changed-paths', nextFolder());

    const listed = await changedPaths(recorded.git)(
      recorded.path('/work/clone'),
      'foedrum/21-1/implement/1',
      recorded.commits.start ?? '',
    );

    assert.deepEqual(listed, {
      kind: 'listed',
      paths: ['src/a new file.ts', 'src/changed.ts', 'src/new name.ts'],
    });
    assert.deepEqual(recorded.unanswered(), []);
    assert.deepEqual(recorded.unused(), []);
  });
});

describe('the recorded git itself', () => {
  const nextFolder = suiteFolders('recorded-git');

  it('fails a call the recording holds no answer for, and lists it, so a test sees a failure the code swallowed', async () => {
    const recorded = gitOnRecording('attempt-worktrees/changed-paths', nextFolder());

    const answer = await recorded.git(recorded.path('/work/clone'), ['rev-parse', 'HEAD']);

    assert.equal(answer.code, 128);
    assert.deepEqual(recorded.unanswered(), [['/work/clone', 'rev-parse', 'HEAD']]);
  });
});
