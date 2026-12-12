// The files of a commit for the uncovered-line check (ADR 0274), the shell, on a fake git that
// answers with git's own output, captured once from a real `ls-tree -z`.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFilesAt, sentBackByCellarman, stepCommits } from '../../src/checks/step-commits.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event, ScheduleRoute } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import { isAncestorOf, lineOf, type Parents } from '../helpers/commit-history.ts';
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
  /**
   * The commits of the gauge step after `events`, with the history git answers ancestry from: a
   * commit it lacks is git failing, so a test that names no history shows that nothing was asked.
   */
  const commitsOf = async (
    events: Event[],
    history: Parents = {},
    asked: [commit: string, of: string][] = [],
  ) => {
    const batch = fold([...ordered, ...events]).batches.get('12-1');
    assert.ok(batch);
    const ancestry = isAncestorOf(history);
    return stepCommits(batch, 'gauge', (commit, of) => {
      asked.push([commit, of]);
      return ancestry(commit, of);
    });
  };
  /** The step after the Gauger, scheduled, and a person's rewind of the batch to it with its tree at `sha`. */
  const rewoundToImplement = (sha: string): Event[] => [
    eventBuilders['step.scheduled']({
      batchId: '12-1',
      stepId: 'implement',
      attempt: 1,
      deadlineAt,
    }),
    eventBuilders['batch.rewound']({
      batchId: '12-1',
      toStepId: 'implement',
      by: 'maintainer',
      via: 'terminal',
      shas: { 'Acme/API': sha },
    }),
  ];

  it('ends at the tip the attempt that succeeded recorded, never at its branch, which the cleanup removes', async () => {
    const commits = await commitsOf([
      eventBuilders['step.scheduled']({ ...ids(1), deadlineAt }),
      eventBuilders['step.started']({ at, ...ids(1), worktree: worktreeOf(1, START) }),
      eventBuilders['step.finished']({ at, ...ids(1), outcome: succeeded, tip: FIRST_TIP }),
    ]);
    assert.deepEqual(commits, [{ from: START, to: FIRST_TIP }]);
  });

  it('gives each round that succeeded its own range, from where it started to the tip it recorded', async () => {
    const commits = await commitsOf([
      eventBuilders['step.scheduled']({ ...ids(1), deadlineAt }),
      eventBuilders['step.started']({ at, ...ids(1), worktree: worktreeOf(1, START) }),
      eventBuilders['step.finished']({ at, ...ids(1), outcome: succeeded, tip: FIRST_TIP }),
      eventBuilders['step.scheduled']({ ...ids(2), deadlineAt }),
      eventBuilders['step.started']({ at, ...ids(2), worktree: worktreeOf(2, FIRST_TIP) }),
      eventBuilders['step.finished']({ at, ...ids(2), outcome: succeeded, tip: SECOND_TIP }),
    ]);
    assert.deepEqual(commits, [
      { from: START, to: FIRST_TIP },
      { from: FIRST_TIP, to: SECOND_TIP },
    ]);
  });

  it('ends at the tip of the latest attempt that succeeded, not of a later one that failed', async () => {
    const commits = await commitsOf([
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
    assert.deepEqual(commits, [{ from: START, to: FIRST_TIP }]);
  });

  it('ends at the tip the resuming attempt recorded when it finished the session of a crashed one', async () => {
    const commits = await commitsOf([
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
    assert.deepEqual(commits, [{ from: START, to: SECOND_TIP }]);
  });

  it('has no commits for a step none of whose attempts succeeded (regression test)', async () => {
    const failed = eventBuilders['step.finished']({
      at,
      ...ids(1),
      outcome: { kind: 'failed', retryable: false, reason: 'tests fail' },
    });
    assert.equal(
      await commitsOf([
        eventBuilders['step.scheduled']({ ...ids(1), deadlineAt }),
        eventBuilders['step.started']({ at, ...ids(1), worktree: worktreeOf(1, START) }),
        failed,
      ]),
      undefined,
    );
  });

  it('ends where a later rewind put the batch, back past the tip of its latest success', async () => {
    const commits = await commitsOf(
      [
        eventBuilders['step.scheduled']({ ...ids(1), deadlineAt }),
        eventBuilders['step.started']({ at, ...ids(1), worktree: worktreeOf(1, START) }),
        eventBuilders['step.finished']({ at, ...ids(1), outcome: succeeded, tip: FIRST_TIP }),
        eventBuilders['step.scheduled']({ ...ids(2), deadlineAt }),
        eventBuilders['step.started']({ at, ...ids(2), worktree: worktreeOf(2, FIRST_TIP) }),
        eventBuilders['step.finished']({ at, ...ids(2), outcome: succeeded, tip: SECOND_TIP }),
        // The tree of the batch goes back to the first tip.
        ...rewoundToImplement(FIRST_TIP),
      ],
      lineOf(START, FIRST_TIP, SECOND_TIP),
    );
    // The first round as it was; the second starts where the rewind put the batch, so it is left out.
    assert.deepEqual(commits, [{ from: START, to: FIRST_TIP }]);
  });

  it('puts no range past where a later rewind put the batch, nor one that runs backwards, when several rounds lie behind it', async () => {
    const THIRD_TIP = 'f'.repeat(40);
    const commits = await commitsOf(
      [
        eventBuilders['step.scheduled']({ ...ids(1), deadlineAt }),
        eventBuilders['step.started']({ at, ...ids(1), worktree: worktreeOf(1, START) }),
        eventBuilders['step.finished']({ at, ...ids(1), outcome: succeeded, tip: FIRST_TIP }),
        eventBuilders['step.scheduled']({ ...ids(2), deadlineAt }),
        eventBuilders['step.started']({ at, ...ids(2), worktree: worktreeOf(2, FIRST_TIP) }),
        eventBuilders['step.finished']({ at, ...ids(2), outcome: succeeded, tip: SECOND_TIP }),
        eventBuilders['step.scheduled']({ ...ids(3), deadlineAt }),
        eventBuilders['step.started']({ at, ...ids(3), worktree: worktreeOf(3, SECOND_TIP) }),
        eventBuilders['step.finished']({ at, ...ids(3), outcome: succeeded, tip: THIRD_TIP }),
        // A person rewinds to the next step at the commit before the second and third rounds.
        ...rewoundToImplement(FIRST_TIP),
      ],
      lineOf(START, FIRST_TIP, SECOND_TIP, THIRD_TIP),
    );
    // The rounds that start at or after the commit the rewind put are left out, not cut to nothing.
    assert.deepEqual(commits, [{ from: START, to: FIRST_TIP }]);
  });

  it('ends at the tip of a success after the rewind, which ran from where it put the batch', async () => {
    const asked: [string, string][] = [];
    const commits = await commitsOf(
      [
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
      ],
      // Both tips are children of the start: neither is on the line to the other.
      { [START]: undefined, [SECOND_TIP]: START, [FIRST_TIP]: START },
      asked,
    );
    // The round the rewind dropped is no commit of the batch: its tip is read nowhere.
    assert.deepEqual(commits, [{ from: START, to: FIRST_TIP }]);
    // The round after the rewind is the run after it: git is asked about no commit of it.
    assert.ok(asked.every(([commit, of]) => commit !== FIRST_TIP && of !== FIRST_TIP));
  });

  describe('a round of its own for each round of the Gauger, leaving out the code between them', () => {
    /** The code the Cellarman's step committed between two rounds, and where the next round starts. */
    const CODE = 'd'.repeat(40);
    const sha = (n: number): string => n.toString(16).padStart(2, '0').repeat(20);
    /** A round of the gauge step that started at `commit`, scheduled as `how` and ending as `outcome`. */
    const gaugeRound = (
      attempt: number,
      commit: string,
      how: { route?: ScheduleRoute; retry?: true; answered?: true; tip?: string } = {},
      outcome: StepOutcome = succeeded,
    ): Event[] => {
      const { tip, ...scheduled } = how;
      return [
        eventBuilders['step.scheduled']({ ...ids(attempt), deadlineAt, ...scheduled }),
        eventBuilders['step.started']({
          at,
          ...ids(attempt),
          worktree: worktreeOf(attempt, commit),
        }),
        eventBuilders['step.finished']({
          at,
          ...ids(attempt),
          outcome,
          ...(tip === undefined ? {} : { tip }),
        }),
      ];
    };
    /** The Cellarman's attempt of the implement step, from commit `from` to `tip`. */
    const implementRound = (attempt: number, from: string, tip: string): Event[] => {
      const ref = { batchId: '12-1', stepId: 'implement', attempt };
      return [
        eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
        eventBuilders['step.started']({
          at,
          ...ref,
          worktree: { ...worktreeOf(attempt, from), branch: `foedrum/12-1/implement/${attempt}` },
        }),
        eventBuilders['step.finished']({ at, ...ref, outcome: succeeded, tip }),
      ];
    };
    const findings: ScheduleRoute = { from: 'implement', why: 'findings' };
    const sentBack = (...rest: Event[]) => [
      ...gaugeRound(1, START, { tip: FIRST_TIP }),
      ...implementRound(1, FIRST_TIP, CODE),
      ...rest,
    ];

    it("reads a round the Cellarman's findings route sent back from where it started, not from where the first round did", async () => {
      const commits = await commitsOf(
        sentBack(...gaugeRound(2, CODE, { route: findings, tip: SECOND_TIP })),
      );
      assert.deepEqual(commits, [
        { from: START, to: FIRST_TIP },
        { from: CODE, to: SECOND_TIP },
      ]);
    });

    it("reads a round the Cellarman's failed route sent back from where it started", async () => {
      const route: ScheduleRoute = { from: 'implement', why: 'failed' };
      const commits = await commitsOf(sentBack(...gaugeRound(2, CODE, { route, tip: SECOND_TIP })));
      assert.deepEqual(commits, [
        { from: START, to: FIRST_TIP },
        { from: CODE, to: SECOND_TIP },
      ]);
    });

    it('ends a round at the tip of the retry that succeeded, which ran in the worktree the round started in', async () => {
      const crashed: StepOutcome = { kind: 'failed', retryable: true, reason: 'claude crashed' };
      const commits = await commitsOf(
        sentBack(
          ...gaugeRound(2, CODE, { route: findings }, crashed),
          eventBuilders['step.scheduled']({ ...ids(3), deadlineAt, retry: true }),
          eventBuilders['step.started']({ at, ...ids(3) }),
          eventBuilders['step.finished']({ at, ...ids(3), outcome: succeeded, tip: SECOND_TIP }),
        ),
      );
      assert.deepEqual(commits, [
        { from: START, to: FIRST_TIP },
        { from: CODE, to: SECOND_TIP },
      ]);
    });

    it('ends a round at the tip of the attempt that answered its questions', async () => {
      const asking: StepOutcome = {
        kind: 'needs_input',
        questions: [
          { q: 'Which flag?', options: ['--json'], recommended: '--json', whyBlocking: 'x' },
        ],
      };
      const commits = await commitsOf(
        sentBack(
          ...gaugeRound(2, CODE, { route: findings }, asking),
          eventBuilders['step.scheduled']({ ...ids(3), deadlineAt, answered: true }),
          eventBuilders['step.started']({ at, ...ids(3) }),
          eventBuilders['step.finished']({ at, ...ids(3), outcome: succeeded, tip: SECOND_TIP }),
        ),
      );
      assert.deepEqual(commits, [
        { from: START, to: FIRST_TIP },
        { from: CODE, to: SECOND_TIP },
      ]);
    });

    it('has no range for a round after the Cellarman that did not succeed, so its code is read as no one’s', async () => {
      const failed: StepOutcome = { kind: 'failed', retryable: false, reason: 'tests fail' };
      const commits = await commitsOf(
        sentBack(...gaugeRound(2, CODE, { route: findings }, failed)),
      );
      assert.deepEqual(commits, [{ from: START, to: FIRST_TIP }]);
    });

    it('gives each of five rounds with the Cellarman between them its own range', async () => {
      const rounds = [1, 2, 3, 4, 5];
      // Round n ends at the tip sha(n); the Cellarman then commits up to sha(n + 20), where round n + 1 starts.
      const startOf = (round: number): string => (round === 1 ? START : sha(round + 19));
      const events = rounds.flatMap((round) => [
        ...gaugeRound(
          round,
          startOf(round),
          round === 1 ? { tip: sha(round) } : { route: findings, tip: sha(round) },
        ),
        ...implementRound(round, sha(round), sha(round + 20)),
      ]);
      assert.deepEqual(
        await commitsOf(events),
        rounds.map((round) => ({ from: startOf(round), to: sha(round) })),
      );
    });

    it('reads a round a rewind to the gauge step at the code scheduled from that commit, with no range across the code', async () => {
      const commits = await commitsOf(
        [
          ...gaugeRound(1, START, { tip: FIRST_TIP }),
          ...implementRound(1, FIRST_TIP, CODE),
          eventBuilders['batch.rewound']({
            batchId: '12-1',
            toStepId: 'gauge',
            by: 'maintainer',
            via: 'terminal',
            shas: { 'Acme/API': CODE },
          }),
          ...gaugeRound(2, CODE, { tip: SECOND_TIP }),
        ],
        lineOf(START, FIRST_TIP, CODE, SECOND_TIP),
      );
      // The first round keeps its own tip: no range runs from where the Gauger first started across the code.
      assert.deepEqual(commits, [
        { from: START, to: FIRST_TIP },
        { from: CODE, to: SECOND_TIP },
      ]);
    });
  });
});
