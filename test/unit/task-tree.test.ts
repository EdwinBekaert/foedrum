import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Attempt, Batch, Step, TaskTree } from '../../src/engine/fold.ts';
import { attemptStart, inCurrentRun, taskTreeStart } from '../../src/engine/task-tree.ts';

const repository = { repo: 'acme/app', base: 'origin/main' };
const batchWith = (taskTree?: TaskTree): Batch => ({
  id: 'b1',
  issue: 1,
  lane: { kind: 'brewing' },
  steps: new Map(),
  rewinds: [],
  ...(taskTree === undefined ? {} : { taskTree }),
});
const sha = 'd'.repeat(40);

describe('taskTreeStart (ADR 0066)', () => {
  it('starts at the base while the batch has no task tree', () => {
    assert.equal(taskTreeStart(batchWith(), repository), 'origin/main');
  });

  it("starts at the branch of the task tree's attempt, built from the attempt", () => {
    const tree = { kind: 'attempt', stepId: 'plan', attempt: 2, repo: 'Acme/App' } as const;
    assert.equal(taskTreeStart(batchWith(tree), repository), 'refs/heads/foedrum/b1/plan/2');
  });

  it("starts at a rewind's commit of the batch's repository, its name in any case", () => {
    const tree = {
      kind: 'rewound',
      shas: { 'acme/lib': 'e'.repeat(40), 'ACME/app': sha },
    } as const;
    assert.equal(taskTreeStart(batchWith(tree), repository), sha);
  });

  it('throws for a task tree in another repository, and a rewind that names no commit of it', () => {
    const elsewhere = { kind: 'attempt', stepId: 'plan', attempt: 1, repo: 'acme/lib' } as const;
    assert.throws(
      () => taskTreeStart(batchWith(elsewhere), repository),
      /^Error: the task tree of batch b1 is in acme\/lib, not acme\/app$/,
    );
    const rewound = { kind: 'rewound', shas: { 'acme/lib': sha } } as const;
    assert.throws(
      () => taskTreeStart(batchWith(rewound), repository),
      /^Error: the rewind of batch b1 names no commit of acme\/app$/,
    );
  });
});

describe('inCurrentRun', () => {
  it("counts the first attempt of the batch's path while no rewind or recipe choice began another run", () => {
    const batch = { ...batchWith(), path: [{ stepId: 'gauge', attempt: 1 }] };
    assert.equal(inCurrentRun(batch, 'gauge', 1), true);
  });
});

describe('attemptStart (ADR 0358)', () => {
  const worktree = (stepId: string, attempt: number, repo = 'acme/app') => ({
    repo,
    path: `work/${stepId}/${attempt}`,
    branch: `foedrum/b1/${stepId}/${attempt}`,
    commit: sha,
  });
  const done = (stepId: string, attempt: number, more: Partial<Attempt> = {}): Attempt =>
    ({
      phase: 'finished',
      finishedAt: '2026-10-15T12:00:00.000Z',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt,
      deadlineAt: '2026-11-08T12:00:00.000Z',
      worktree: worktree(stepId, attempt),
      outcome: { kind: 'succeeded', output: null },
      ...more,
    }) as Attempt;
  const failed = (stepId: string, attempt: number): Attempt =>
    done(stepId, attempt, { outcome: { kind: 'failed', retryable: true, reason: 'no' } });
  const stepOf = (id: string, attempts: readonly Attempt[]): [string, Step] => [
    id,
    { id, attempts: new Map(attempts.map((each) => [each.attempt, each])), inputs: [] },
  ];
  /** gauge#1 and implement#1 succeeded, then green#1 failed: the task tree holds the code. */
  const brewed = (more: Partial<Batch> = {}, gauge: readonly Attempt[] = [done('gauge', 1)]) => ({
    ...batchWith({ kind: 'attempt', stepId: 'implement', attempt: 1, repo: 'acme/app' }),
    steps: new Map([
      stepOf('gauge', gauge),
      stepOf('implement', [done('implement', 1)]),
      stepOf('green', [failed('green', 1)]),
    ]),
    path: [
      ...gauge.map(({ attempt }) => ({ stepId: 'gauge', attempt })),
      { stepId: 'implement', attempt: 1 },
      { stepId: 'green', attempt: 1 },
    ],
    ...more,
  });
  const atImplement = 'refs/heads/foedrum/b1/implement/1';

  it('starts the step a red proof proves at the task tree, the latest code, not at its own latest success (ADR 1798d)', () => {
    const gauge = [done('gauge', 1), failed('gauge', 2), done('gauge', 3)];
    assert.equal(attemptStart(brewed({}, gauge), 'gauge', repository, true), atImplement);
  });

  it('starts any other step at the task tree', () => {
    assert.equal(attemptStart(brewed(), 'gauge', repository, false), atImplement);
  });

  it('starts the proven step at the task tree while it has no success', () => {
    assert.equal(
      attemptStart(brewed({}, [failed('gauge', 1)]), 'gauge', repository, true),
      atImplement,
    );
  });

  it('starts the proven step at the task tree when its success came before the latest rewind or recipe choice', () => {
    assert.equal(attemptStart(brewed({ runFrom: 1 }), 'gauge', repository, true), atImplement);
  });

  it('starts the proven step at the task tree when its success is the first attempt of the current run (ADR 1798d)', () => {
    const batch = brewed();
    const path = [{ stepId: 'implement', attempt: 1 }, ...(batch.path ?? [])];
    assert.equal(
      attemptStart({ ...batch, path, runFrom: 1 }, 'gauge', repository, true),
      atImplement,
    );
  });

  it('starts the proven step at the task tree once an open pull request sent the batch back', () => {
    const route = {
      from: 'open',
      why: 'pull_request',
      pullRequest: 'https://github.com/acme/app/pull/7',
      head: sha,
    } as const;
    const batch = brewed();
    const sent = {
      ...batch,
      steps: new Map([
        ...batch.steps,
        stepOf('implement', [done('implement', 1), done('implement', 2, { route })]),
      ]),
    };
    assert.equal(attemptStart(sent, 'gauge', repository, true), atImplement);
  });

  it('starts the proven step at the task tree when its success wrote in another repository', () => {
    const elsewhere = done('gauge', 1, { worktree: worktree('gauge', 1, 'acme/lib') });
    assert.equal(attemptStart(brewed({}, [elsewhere]), 'gauge', repository, true), atImplement);
  });

  describe('after a Cellarman round that ended blocked on findings (ADR 1798d)', () => {
    const blockedTip = 'e'.repeat(40);
    const reason = 'blocked (findings): the older test is wrong';
    /** An attempt a brewer ended blocked on its findings, on a tip when its end recorded one. */
    const blocked = (stepId: string, attempt: number, recorded = true) =>
      done(stepId, attempt, {
        outcome: { kind: 'failed', retryable: false, reason },
        ...(recorded ? { tip: blockedTip } : {}),
      });
    const atBlocked = 'refs/heads/foedrum/b1/implement/2';
    /**
     * gauge#1 and implement#1 succeeded, green#1 failed, and implement#2 ended blocked: the task
     * tree is still implement#1, whose branch the blocked round did not move.
     */
    const stopped = (implement: readonly Attempt[], more: Partial<Batch> = {}): Batch => ({
      ...batchWith({ kind: 'attempt', stepId: 'implement', attempt: 1, repo: 'acme/app' }),
      steps: new Map([
        stepOf('gauge', [done('gauge', 1)]),
        stepOf('implement', implement),
        stepOf('green', [failed('green', 1)]),
      ]),
      path: [
        { stepId: 'gauge', attempt: 1 },
        { stepId: 'implement', attempt: 1 },
        { stepId: 'green', attempt: 1 },
        ...implement.slice(1).map(({ attempt }) => ({ stepId: 'implement', attempt })),
      ],
      ...more,
    });
    const sent = [done('implement', 1), blocked('implement', 2)];

    it("starts the step a red proof proves at the branch of the blocked round's attempt, built from the attempt", () => {
      assert.equal(attemptStart(stopped(sent), 'gauge', repository, true), atBlocked);
    });

    it('starts the proven step at the task tree once a step succeeded after the blocked round', () => {
      const batch = stopped(sent, {
        taskTree: { kind: 'attempt', stepId: 'red', attempt: 2, repo: 'acme/app' },
      });
      const path = [
        ...(batch.path ?? []),
        { stepId: 'gauge', attempt: 2 },
        { stepId: 'red', attempt: 2 },
      ];
      const steps = new Map([
        ...batch.steps,
        stepOf('gauge', [done('gauge', 1), done('gauge', 2)]),
        stepOf('red', [done('red', 2)]),
      ]);
      assert.equal(
        attemptStart({ ...batch, steps, path }, 'gauge', repository, true),
        'refs/heads/foedrum/b1/red/2',
      );
    });

    it('starts the proven step at the latest blocked round when two ended blocked', () => {
      const twice = [done('implement', 1), blocked('implement', 2), blocked('implement', 3)];
      assert.equal(
        attemptStart(stopped(twice), 'gauge', repository, true),
        'refs/heads/foedrum/b1/implement/3',
      );
    });

    it('starts any other step at the task tree: regression test', () => {
      assert.equal(attemptStart(stopped(sent), 'implement', repository, false), atImplement);
    });

    /** The same, its task tree a small fix pushed once `after` attempts of the path had run. */
    const fixedAfter = (after: number): Batch =>
      stopped(sent, { taskTree: { kind: 'fixed', repo: 'acme/app', commit: sha, after } });

    it('starts the proven step at the pushed fix when the blocked round ran before it', () => {
      assert.equal(attemptStart(fixedAfter(4), 'gauge', repository, true), sha);
    });

    it('starts the proven step at a blocked round that ran after a pushed fix', () => {
      assert.equal(attemptStart(fixedAfter(3), 'gauge', repository, true), atBlocked);
    });

    it('starts the proven step at the task tree when the blocked round recorded no tip', () => {
      const none = [done('implement', 1), blocked('implement', 2, false)];
      assert.equal(attemptStart(stopped(none), 'gauge', repository, true), atImplement);
    });

    it('starts the proven step at the task tree after a round the tests guard refused, which records a tip of its own', () => {
      const refused = done('implement', 2, {
        outcome: {
          kind: 'failed',
          retryable: true,
          reason: 'the guard testsUnchanged: the attempt changed or removed a line of the tests',
        },
        tip: blockedTip,
      });
      const batch = stopped([done('implement', 1), refused]);
      assert.equal(attemptStart(batch, 'gauge', repository, true), atImplement);
    });

    it('starts the proven step at the rewind commit when the rewind came after the blocked round: regression test', () => {
      const batch = stopped(sent, { taskTree: { kind: 'rewound', shas: { 'acme/app': sha } } });
      const rewound = { ...batch, runFrom: batch.path?.length ?? 0 };
      assert.equal(attemptStart(rewound, 'gauge', repository, true), sha);
    });

    it('starts the proven step at the task tree when the blocked round ran in another repository', () => {
      const elsewhere = done('implement', 2, {
        outcome: { kind: 'failed', retryable: false, reason },
        tip: blockedTip,
        worktree: worktree('implement', 2, 'acme/lib'),
      });
      const batch = stopped([done('implement', 1), elsewhere]);
      assert.equal(attemptStart(batch, 'gauge', repository, true), atImplement);
    });

    it("starts the Gauger at a blocked round's tip when an open pull request sent the batch back", () => {
      const route = {
        from: 'open',
        why: 'pull_request',
        pullRequest: 'https://github.com/acme/app/pull/7',
        head: sha,
      } as const;
      const batch = stopped([
        done('implement', 1),
        done('implement', 2, { route }),
        blocked('implement', 3),
      ]);
      assert.equal(
        attemptStart(batch, 'gauge', repository, true),
        'refs/heads/foedrum/b1/implement/3',
      );
    });
  });
});

describe('attemptStart of a resumed success (ADR 0358, ADR 0117)', () => {
  it('starts at the branch of the worktree the resumed session ran in', () => {
    const sha = 'd'.repeat(40);
    const session = { id: 's1', agent: 'claude_sub', worktree: 'work/gauge/1' };
    const first = {
      phase: 'finished',
      finishedAt: '2026-10-15T12:00:00.000Z',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 1,
      deadlineAt: '2026-11-08T12:00:00.000Z',
      session,
      worktree: {
        repo: 'acme/app',
        path: 'work/gauge/1',
        branch: 'foedrum/b1/gauge/1',
        commit: sha,
      },
      outcome: { kind: 'failed', retryable: true, reason: 'turns ran out' },
    } as const;
    const resumed = {
      phase: 'finished',
      finishedAt: '2026-10-15T12:00:00.000Z',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 2,
      deadlineAt: '2026-11-08T12:00:00.000Z',
      session: { id: 's1', agent: 'claude_sub', resumes: 's1', worktree: 'work/gauge/1' },
      outcome: { kind: 'succeeded', output: null },
    } as const;
    // The task tree the fold gives a resumed success: the attempt whose worktree its session ran in.
    const batch: Batch = {
      ...batchWith({ kind: 'attempt', stepId: 'gauge', attempt: 1, repo: 'acme/app' }),
      steps: new Map([
        [
          'gauge',
          {
            id: 'gauge',
            attempts: new Map<number, Attempt>([
              [1, first],
              [2, resumed],
            ]),
            inputs: [],
          },
        ],
      ]),
    };
    assert.equal(attemptStart(batch, 'gauge', repository, true), 'refs/heads/foedrum/b1/gauge/1');
  });
});
