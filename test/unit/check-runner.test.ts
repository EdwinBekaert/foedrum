// The check runner: for an attempt of a check step the driver started, it runs the step's checks
// in the attempt's worktree through an injected process runner.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createCheckRunner } from '../../src/checks/check-runner.ts';
import type { RepositoryChecks } from '../../src/checks/gravity.ts';
import { baseMergeKey } from '../../src/engine/base-merge.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import type { StepChecks } from '../../src/engine/recipe-files.ts';
import type { ExecOptions, ExecProcess, ExecResult } from '../../src/platform/processes.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { CheckRef } from '../../src/schemas/recipe.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import type { Git } from '../../src/workspace/git.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { attemptBranch, worktreeAttempt } from '../helpers/worktree-attempt-events.ts';

const worktree = join('/work', 'acme.api', 'attempts', '12-1', 'green', '1');
const ref = { batchId: '12-1', stepId: 'green', attempt: 1 };
const now = new Date('2026-10-17T12:00:00.000Z');
const deadlineAt = '2026-10-17T12:30:00.000Z';
// The brewers' environment: a minimal base and the runner's forced variables.
const env = { base: { PATH: '/usr/bin' }, forced: { npm_config_ignore_scripts: 'true' } };

const ordered: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'pale', reason: 'l' }),
  eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
];
const started: Event = eventBuilders['step.started']({
  ...ref,
  at: now.toISOString(),
  worktree: {
    repo: 'acme/api',
    path: worktree,
    branch: 'foedrum/12-1/green/1',
    commit: 'c'.repeat(40),
  },
});

const repository: RepositoryChecks = {
  build: null,
  typecheck: 'npm run typecheck',
  lint: 'npm run lint',
  format: null,
  test: 'npm test',
};

type Script = Partial<ExecResult> | 'hang';

/** A process runner that answers each command line as scripted, and records each call. */
const fakeExec = (scripts: Record<string, Script> = {}) => {
  const calls: { file: string; args: readonly string[]; options: ExecOptions }[] = [];
  const exec: ExecProcess = (file, args, options) => {
    calls.push({ file, args, options });
    const script = scripts[file] ?? {};
    if (script === 'hang') {
      return new Promise((done) => {
        options.signal?.addEventListener('abort', () =>
          done({ exitCode: null, stdout: '', stderr: '', output: 'ok 1\n', killed: 'stopped' }),
        );
      });
    }
    const output = script.output ?? '';
    return Promise.resolve({ exitCode: 0, stdout: output, stderr: '', output, ...script });
  };
  return { calls, exec };
};

const setup = ({
  checks = ['test'],
  scripts = {},
  events = [...ordered, started],
  repo = repository,
  platform = 'linux',
  layers = env,
  clock = () => now,
  git,
}: {
  checks?: readonly CheckRef[];
  scripts?: Record<string, Script>;
  events?: Event[];
  /** `null`: foedrum.jsonc lists none for the repository. */
  repo?: RepositoryChecks | null;
  platform?: NodeJS.Platform;
  layers?: { base: Record<string, string>; forced: Record<string, string> };
  clock?: () => Date;
  /** Git's answers; none by default: a check step that reads no commits never asks. */
  git?: Git;
} = {}) => {
  const { calls, exec } = fakeExec(scripts);
  const stepChecks: StepChecks = {
    find: (recipe, stepId) => (recipe === 'pale' && stepId === 'green' ? checks : undefined),
    any: () => true,
    proves: () => undefined,
    redProof: () => undefined,
  };
  const repos: string[] = [];
  const runner = createCheckRunner({
    state: () => fold(events),
    checks: stepChecks,
    repositoryChecks: (name) => {
      repos.push(name);
      return repo ?? undefined;
    },
    testReport: () => undefined,
    exec,
    git: git ?? (() => Promise.reject(new Error('a check step reads no commits'))),
    clone: () => {
      if (git === undefined) throw new Error('a check step reads no commits');
      return '/clones/acme.api';
    },
    env: layers,
    clock,
    platform,
  });
  return { calls, repos, runner };
};

const limits = { outDoc: { file: 'out.md', schema: undefined as never } };

describe('createCheckRunner', () => {
  it("runs the step's checks in order in the attempt's worktree, through the shell, until the deadline", async () => {
    const { calls, repos, runner } = setup({
      checks: ['lint', 'test'],
      scripts: { 'npm test': { output: 'ok 1\n' } },
    });
    const end = await runner.start({ ref, limits }).ended;
    assert.deepEqual(repos, ['acme/api']);
    assert.deepEqual(
      calls.map(({ file, args }) => [file, args]),
      [
        ['npm run lint', []],
        ['npm test', []],
      ],
    );
    for (const { options } of calls) {
      assert.equal(options.cwd, worktree);
      assert.deepEqual(options.env, {
        PATH: '/usr/bin',
        npm_config_ignore_scripts: 'true',
        FOEDRUM_CHECK: '1',
      });
      assert.equal(options.shell, true);
      // On Windows the whole tree goes with a kill, also what a test runner left.
      assert.equal(options.jobObject, true);
      // Ten seconds short of the deadline: the kill and its grace end before a tick expires it.
      assert.equal(options.timeoutMs, 30 * 60_000 - 10_000);
      assert.ok(options.signal instanceof AbortSignal);
    }
    assert.deepEqual(end, {
      ending: { kind: 'succeeded', output: null },
      // The clock stands still: each run took no time.
      readings: [
        {
          result: 'exited',
          check: 'lint',
          command: 'npm run lint',
          durationMs: 0,
          exitCode: 0,
          tail: '',
        },
        {
          result: 'exited',
          check: 'test',
          command: 'npm test',
          durationMs: 0,
          exitCode: 0,
          tail: 'ok 1\n',
        },
      ],
    });
  });

  // A check is the engine's own work in the step, and a reading says how long it took.
  it('records how long each check took, by the clock before and after its run', async () => {
    // The clock moves on with every run: the first check takes three seconds, the next four minutes.
    const took = [3_000, 240_000];
    const ran: { calls?: readonly unknown[] } = {};
    const { calls, runner } = setup({
      checks: ['lint', 'test'],
      clock: () =>
        new Date(
          now.getTime() +
            took.slice(0, ran.calls?.length ?? 0).reduce((sum, each) => sum + each, 0),
        ),
    });
    ran.calls = calls;
    const end = await runner.start({ ref, limits }).ended;
    assert.deepEqual(
      end.readings?.map((reading) => ('durationMs' in reading ? reading.durationMs : undefined)),
      [3_000, 240_000],
    );
  });

  it('records the time of a check that failed, the one that ends the step', async () => {
    const ran: { calls?: readonly unknown[] } = {};
    const { calls, runner } = setup({
      checks: ['typecheck', 'test', 'lint'],
      scripts: { 'npm test': { exitCode: 1, output: 'not ok 1\n' } },
      clock: () => new Date(now.getTime() + 7_000 * (ran.calls?.length ?? 0)),
    });
    ran.calls = calls;
    const end = await runner.start({ ref, limits }).ended;
    assert.deepEqual(
      end.readings?.map((reading) => ('durationMs' in reading ? reading.durationMs : undefined)),
      [7_000, 7_000],
    );
  });

  it('stops at the first check that fails, and fails the step without a retry', async () => {
    const { calls, runner } = setup({
      checks: ['typecheck', 'test', 'lint'],
      scripts: { 'npm test': { exitCode: 1, output: 'not ok 1\n' } },
    });
    const end = await runner.start({ ref, limits }).ended;
    assert.deepEqual(
      calls.map(({ file }) => file),
      ['npm run typecheck', 'npm test'],
    );
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: false,
      reason: 'the check "test" (npm test) failed with exit code 1',
    });
    assert.deepEqual(end.readings?.at(-1), {
      result: 'exited',
      check: 'test',
      command: 'npm test',
      durationMs: 0,
      exitCode: 1,
      tail: 'not ok 1\n',
    });
  });

  it("runs testChanged from the batch's start in place of test, and its reading says so (ADR 0242)", async () => {
    const start = 'a'.repeat(40);
    // The batch started at another commit than the check step's worktree, with its gauge step.
    const gauge = { batchId: '12-1', stepId: 'gauge', attempt: 1 };
    const events: Event[] = [
      ...ordered.slice(0, 2),
      eventBuilders['step.scheduled']({ ...gauge, deadlineAt }),
      eventBuilders['step.started']({
        ...gauge,
        worktree: { repo: 'acme/api', path: 'g', branch: 'foedrum/12-1/gauge/1', commit: start },
      }),
      ...ordered.slice(2),
      started,
    ];
    const changed = `vitest run --changed ${start}`;
    const { calls, runner } = setup({
      checks: ['lint', 'test'],
      events,
      repo: { ...repository, testChanged: 'vitest run --changed {base}' },
    });
    const end = await runner.start({ ref, limits }).ended;
    assert.deepEqual(
      calls.map(({ file }) => file),
      ['npm run lint', changed],
    );
    assert.deepEqual(end.readings?.at(-1), {
      result: 'exited',
      check: 'test',
      changed: true,
      command: changed,
      durationMs: 0,
      exitCode: 0,
      tail: '',
    });
  });

  describe("a later green's testChanged base", () => {
    const start = 'a'.repeat(40);
    const checkedByFirst = 'c'.repeat(40);
    const checkedByLater = 'e'.repeat(40);
    const mergedByFirst = { base: 'b'.repeat(40), merged: 'f'.repeat(40) };
    const passed = { kind: 'succeeded', output: null } as const;
    const failed = { kind: 'failed', retryable: false, reason: 'the check "test" failed' } as const;
    const greenAt = (attempt: number) => ({ ...ref, attempt });
    // The batch started at the first step that succeeded, the gauge's.
    const gaugeDone: Event[] = [
      ...ordered.slice(0, 2),
      ...worktreeAttempt('gauge', 1, start, passed),
    ];
    /** A green attempt that started at `commit`, and ended as `outcome` when it has one. */
    const green = (attempt: number, commit: string, outcome?: StepOutcome) =>
      worktreeAttempt('green', attempt, commit, outcome);
    /**
     * Git says the commits in `onLine` are on the line to the branch of green attempt `attempt`,
     * and no commit is on the line to any other head, the attempt's start commit and the batch's
     * start among them: the merge before the check is made on the branch, after the start commit.
     */
    const gitWith =
      (attempt: number, onLine: readonly string[]): Git =>
      async (_cwd, args) => ({
        code:
          args[0] === 'merge-base' &&
          args[1] === '--is-ancestor' &&
          onLine.includes(args[2] ?? '') &&
          args[3] === `refs/heads/${attemptBranch('green', attempt)}`
            ? 0
            : 1,
        stdout: '',
        stderr: '',
      });
    const repo = { ...repository, testChanged: 'vitest run --changed {base}' };
    /** The test command line green attempt `attempt` ran. */
    const ranBy = async (attempt: number, events: Event[], onLine: readonly string[]) => {
      const { calls, runner } = setup({
        checks: ['test'],
        events,
        repo,
        git: gitWith(attempt, onLine),
      });
      const end = await runner.start({ ref: greenAt(attempt), limits }).ended;
      assert.equal(end.ending.kind, 'succeeded');
      return calls.map(({ file }) => file);
    };
    const since = (commit: string) => [`vitest run --changed ${commit}`];

    it('runs only the tests closest to the files changed since the tree an earlier green passed, when it is on the line', async () => {
      const events = [
        ...gaugeDone,
        ...green(1, checkedByFirst, passed),
        ...green(2, checkedByLater),
      ];
      assert.deepEqual(await ranBy(2, events, [checkedByFirst]), since(checkedByFirst));
    });

    it('reads the change from the merge the passing green made at its start, not from the base it merged', async () => {
      const events: Event[] = [
        ...gaugeDone,
        ...green(1, checkedByFirst, passed),
        eventBuilders['effect.applied']({
          key: effectKey.encode(baseMergeKey(greenAt(1))),
          result: mergedByFirst,
        }),
        ...green(2, checkedByLater),
      ];
      assert.deepEqual(await ranBy(2, events, [mergedByFirst.merged]), since(mergedByFirst.merged));
    });

    it("reads the change from the passing green's tree, not from the base the running green merged, when both are on the line", async () => {
      const mergedByLater = { base: '1'.repeat(40), merged: '2'.repeat(40) };
      const events: Event[] = [
        ...gaugeDone,
        ...green(1, checkedByFirst, passed),
        ...green(2, checkedByLater),
        eventBuilders['effect.applied']({
          key: effectKey.encode(baseMergeKey(greenAt(2))),
          result: mergedByLater,
        }),
      ];
      // Main's files count in the change: the merge the running green made sits after the tree.
      assert.deepEqual(
        await ranBy(2, events, [checkedByFirst, mergedByLater.merged]),
        since(checkedByFirst),
      );
    });

    it('reads the change from the latest passing green, when several passed', async () => {
      const events = [
        ...gaugeDone,
        ...green(1, checkedByFirst, passed),
        ...green(2, checkedByLater, passed),
        ...green(3, 'd'.repeat(40)),
      ];
      assert.deepEqual(
        await ranBy(3, events, [checkedByFirst, checkedByLater]),
        since(checkedByLater),
      );
    });

    it("reads the change from the batch's start when the green before it failed", async () => {
      const events = [
        ...gaugeDone,
        ...green(1, checkedByFirst, failed),
        ...green(2, checkedByLater),
      ];
      assert.deepEqual(await ranBy(2, events, [checkedByFirst]), since(start));
    });

    it("reads the change from the batch's start for a retry after a green that failed, though one passed before it", async () => {
      const events = [
        ...gaugeDone,
        ...green(1, checkedByFirst, passed),
        ...green(2, checkedByLater, failed),
        ...green(3, 'd'.repeat(40)),
      ];
      assert.deepEqual(await ranBy(3, events, [checkedByFirst, checkedByLater]), since(start));
    });

    it("reads the change from the batch's start when the passing green's tree is not on the line", async () => {
      const events = [
        ...gaugeDone,
        ...green(1, checkedByFirst, passed),
        ...green(2, checkedByLater),
      ];
      assert.deepEqual(await ranBy(2, events, []), since(start));
    });

    // Brewery 325-1's green #6: the base main's tip held, beside where the change starts, so the
    // selection leaves out the files only main changed since the passing green (ADR 1834).
    describe('with the base the tip holds as {merged}', () => {
      const withMerged = {
        ...repository,
        testChanged: 'vitest run --changed {base} --merged {merged}',
      };
      const mergedByLater = { base: '1'.repeat(40), merged: '2'.repeat(40) };
      const ranWith = async (attempt: number, events: Event[], onLine: readonly string[]) => {
        const { calls, runner } = setup({
          checks: ['test'],
          events,
          repo: withMerged,
          git: gitWith(attempt, onLine),
        });
        const end = await runner.start({ ref: greenAt(attempt), limits }).ended;
        assert.equal(end.ending.kind, 'succeeded');
        return calls.map(({ file }) => file);
      };
      const line = (base: string, merged: string) => [
        `vitest run --changed ${base} --merged ${merged}`,
      ];

      it("puts the base a merge of main after the passing green's tree brought in {merged}", async () => {
        const events: Event[] = [
          ...gaugeDone,
          ...green(1, checkedByFirst, passed),
          ...green(2, checkedByLater),
          eventBuilders['effect.applied']({
            key: effectKey.encode(baseMergeKey(greenAt(2))),
            result: mergedByLater,
          }),
        ];
        assert.deepEqual(
          await ranWith(2, events, [checkedByFirst, mergedByLater.merged]),
          line(checkedByFirst, mergedByLater.base),
        );
      });

      it("puts the batch's start in {merged} when no merge lies on the line", async () => {
        const events = [
          ...gaugeDone,
          ...green(1, checkedByFirst, passed),
          ...green(2, checkedByLater),
        ];
        assert.deepEqual(await ranWith(2, events, [checkedByFirst]), line(checkedByFirst, start));
      });

      it('puts the merged base in both when the green before it failed', async () => {
        const events: Event[] = [
          ...gaugeDone,
          ...green(1, checkedByFirst, failed),
          ...green(2, checkedByLater),
          eventBuilders['effect.applied']({
            key: effectKey.encode(baseMergeKey(greenAt(2))),
            result: mergedByLater,
          }),
        ];
        assert.deepEqual(
          await ranWith(2, events, [checkedByFirst, mergedByLater.merged]),
          line(mergedByLater.base, mergedByLater.base),
        );
      });
    });
  });

  it('skips a check the repository has none of, and runs nothing for it', async () => {
    const { calls, runner } = setup({ checks: ['build', 'format'] });
    const end = await runner.start({ ref, limits }).ended;
    assert.deepEqual(calls, []);
    assert.deepEqual(end, {
      ending: { kind: 'succeeded', output: null },
      readings: [
        { result: 'skipped', check: 'build' },
        { result: 'skipped', check: 'format' },
      ],
    });
  });

  it("runs a Brewery's literal command without asking the repository", async () => {
    const { calls, repos, runner } = setup({
      checks: [{ run: 'make e2e', linux: 'make -j e2e' }],
      repo: null,
    });
    const end = await runner.start({ ref, limits }).ended;
    assert.deepEqual(repos, []);
    assert.deepEqual(
      calls.map(({ file }) => file),
      ['make -j e2e'],
    );
    assert.equal(end.ending.kind, 'succeeded');
  });

  it("runs a check in the brewers' environment, a forced variable winning in any case on Windows", async () => {
    // Windows spells PATH as Path in the base.
    const { calls, runner } = setup({
      platform: 'win32',
      layers: {
        base: { Path: 'C:\\bin', SystemRoot: 'C:\\Windows' },
        forced: { PATH: 'C:\\forced', npm_config_ignore_scripts: 'true' },
      },
    });
    await runner.start({ ref, limits }).ended;
    assert.deepEqual(calls[0]?.options.env, {
      PATH: 'C:\\forced',
      SystemRoot: 'C:\\Windows',
      npm_config_ignore_scripts: 'true',
      FOEDRUM_CHECK: '1',
    });
  });

  it('tells each check it runs for Foedrum, so its test command keeps normal priority (ADR 1890)', async () => {
    const { calls, runner } = setup({ checks: ['lint', 'test'] });
    await runner.start({ ref, limits }).ended;
    assert.equal(calls.length, 2);
    for (const { options } of calls) assert.equal(options.env?.FOEDRUM_CHECK, '1');
  });

  it('says in each reading of a command that ran on native Windows that it ran unsandboxed (ADR 0076)', async () => {
    const { runner } = setup({
      platform: 'win32',
      checks: ['build', 'lint', 'test'],
      scripts: { 'npm test': { exitCode: 1, output: 'not ok 1\n' } },
    });
    const end = await runner.start({ ref, limits }).ended;
    assert.deepEqual(end.readings, [
      { result: 'skipped', check: 'build' },
      {
        result: 'exited',
        check: 'lint',
        command: 'npm run lint',
        durationMs: 0,
        unsandboxed: true,
        exitCode: 0,
        tail: '',
      },
      {
        result: 'exited',
        check: 'test',
        command: 'npm test',
        durationMs: 0,
        unsandboxed: true,
        exitCode: 1,
        tail: 'not ok 1\n',
      },
    ]);
  });

  // A check has the network, outside the sandbox: claude's login must not reach it.
  it("leaves claude's credentials and settings out of a check's environment", async () => {
    const { calls, runner } = setup({
      layers: {
        base: {
          PATH: '/usr/bin',
          ANTHROPIC_API_KEY: 'sk-ant-key',
          ANTHROPIC_AUTH_TOKEN: 'token',
          CLAUDE_CONFIG_DIR: '/home/ann/.claude',
          CLAUDE_CODE_GIT_BASH_PATH: '/git/bin/bash',
        },
        forced: { npm_config_ignore_scripts: 'true' },
      },
    });
    await runner.start({ ref, limits }).ended;
    assert.deepEqual(calls[0]?.options.env, {
      PATH: '/usr/bin',
      npm_config_ignore_scripts: 'true',
      FOEDRUM_CHECK: '1',
    });
  });

  it('leaves them out in any case on Windows', async () => {
    const { calls, runner } = setup({
      platform: 'win32',
      layers: {
        base: { Path: 'C:\\bin', Anthropic_Api_Key: 'sk-ant-key', claude_config_dir: 'C:\\c' },
        forced: {},
      },
    });
    await runner.start({ ref, limits }).ended;
    assert.deepEqual(calls[0]?.options.env, { Path: 'C:\\bin', FOEDRUM_CHECK: '1' });
  });

  it('gives each check only what the checks before it left of the deadline', async () => {
    // Each check takes ten minutes of the step's thirty: the clock moves on with every one run.
    const ran: { calls?: readonly unknown[] } = {};
    const { calls, runner } = setup({
      checks: ['typecheck', 'lint', 'test'],
      clock: () => new Date(now.getTime() + 10 * 60_000 * (ran.calls?.length ?? 0)),
    });
    ran.calls = calls;
    await runner.start({ ref, limits }).ended;
    assert.deepEqual(
      calls.map(({ options }) => options.timeoutMs),
      [30 * 60_000 - 10_000, 20 * 60_000 - 10_000, 10 * 60_000 - 10_000],
    );
  });

  it('gives a check what is left until the deadline, at least a millisecond', async () => {
    const late = [...ordered.slice(0, 2), { ...ordered[2], deadlineAt: now.toISOString() }];
    const { calls, runner } = setup({ events: [...late, started] as Event[] });
    await runner.start({ ref, limits }).ended;
    assert.equal(calls[0]?.options.timeoutMs, 1);
  });

  it('gives a check a millisecond when less than the margin before the deadline is left', async () => {
    const soon = new Date(now.getTime() + 5_000).toISOString();
    const late = [...ordered.slice(0, 2), { ...ordered[2], deadlineAt: soon }];
    const { calls, runner } = setup({ events: [...late, started] as Event[] });
    await runner.start({ ref, limits }).ended;
    assert.equal(calls[0]?.options.timeoutMs, 1);
  });

  it('kills the running check when the engine stops the attempt: it is cancelled', async () => {
    const { runner } = setup({ checks: ['test', 'lint'], scripts: { 'npm test': 'hang' } });
    const running = runner.start({ ref, limits });
    await new Promise((resolve) => setImmediate(resolve));
    running.stop();
    const end = await running.ended;
    assert.deepEqual(end, {
      ending: { kind: 'cancelled' },
      readings: [
        {
          result: 'killed',
          check: 'test',
          command: 'npm test',
          durationMs: 0,
          killed: 'stopped',
          tail: 'ok 1\n',
        },
      ],
    });
  });

  it('reports progress while its check runs, so the driver keeps its lease, and none after', async () => {
    const { runner } = setup({ scripts: { 'npm test': 'hang' } });
    assert.equal(runner.progress(ref), undefined);
    const running = runner.start({ ref, limits });
    assert.deepEqual(runner.progress(ref), { lastProgressAt: now, turnsWithoutProgress: 0 });
    assert.equal(runner.progress({ ...ref, attempt: 2 }), undefined);
    running.stop();
    await running.ended;
    assert.equal(runner.progress(ref), undefined);
  });

  it('is blocked by its environment, running nothing, when the attempt has no worktree', async () => {
    const { calls, runner } = setup({
      events: [...ordered, eventBuilders['step.started'](ref)],
    });
    const end = await runner.start({ ref, limits }).ended;
    assert.deepEqual(calls, []);
    assert.deepEqual(end, {
      ending: {
        kind: 'blocked',
        blockerKind: 'environment',
        summary: 'attempt green#1 of batch 12-1 has no worktree to read',
      },
    });
  });

  it('is blocked by its environment when the repository lists no checks', async () => {
    const { calls, runner } = setup({ checks: ['test'], repo: null });
    const end = await runner.start({ ref, limits }).ended;
    assert.deepEqual(calls, []);
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: 'foedrum.jsonc lists no checks of acme/api for the check "test"',
    });
  });

  it("is blocked by a divergence when the step is no check step of the batch's recipe", async () => {
    const other = { ...ref, stepId: 'brew' };
    const { calls, runner } = setup({
      events: [
        ...ordered,
        eventBuilders['step.scheduled']({ ...other, deadlineAt }),
        { ...started, stepId: 'brew' } as Event,
      ],
    });
    const end = await runner.start({ ref: other, limits }).ended;
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'divergence',
      summary: 'recipe pale has no check step brew',
    });
    assert.deepEqual(calls, []);
  });
});
