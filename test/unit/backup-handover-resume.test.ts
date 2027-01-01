// `foedrum resume` of an attempt whose session took over the worktree of an earlier attempt: that
// worktree is recreated, and the session opens in it as its own attempt ran it, on the backup that
// holds its login. An in-memory event store, a fake worktree manager and a fake claude. No process
// starts.

import assert from 'node:assert/strict';
import { join, sep } from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { type ResumeSetup, type ResumeShell, runResume } from '../../src/cli/resume.ts';
import type { ServeRepository } from '../../src/cli/serve-config.ts';
import { attemptKey } from '../../src/engine/attempt-key.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { AttemptRef } from '../../src/workspace/attempt-worktrees.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { claudeModels, otherModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { claudeOnDisk, knowSecondAgent, OTHER_ID, sessionAgent } from '../helpers/session-agent.ts';

const workRoot = join(sep, 'work-root');
const t0 = new Date('2026-10-22T12:00:00.000Z');
const S1 = '0f8fad5b-d9cb-469f-a165-70867728950e';
const S2 = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const pathOf = ({ attempt }: AttemptRef) =>
  join(workRoot, 'attempts', '21-1', 'plan', `${attempt}`);
const first: AttemptRef = { batchId: '21-1', stepId: 'plan', attempt: 1 };
const second: AttemptRef = { ...first, attempt: 2 };

const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['plan'], maxAttempts: 3 }) });
const loaded = loadRecipes({
  recipes: [
    {
      path: 'recipes/pint.jsonc',
      text: recipeText('pint', [brewerStep('plan', 'planner')]),
    },
  ],
  brewers: [{ path: 'brewers/planner.md', text: brewerText('planner') }],
});
assert.ok(loaded.valid);

const repository = {
  repo: 'acme/api',
  source: 'local',
  base: 'origin/main',
  clone: join(sep, 'clones', 'api'),
  tools: [],
} as unknown as ServeRepository;
const apiHelper = '/home/ann/bin/api-key-helper';
const setup: ResumeSetup = {
  workRoot,
  repositories: [repository],
  models: {
    ...claudeModels({ standard: 'sub-model' }),
    settings: { apiKeyHelper: '/home/ann/bin/sub-key-helper' },
  },
  agents: {
    claude_api: {
      ...claudeModels({ standard: 'api-model' }),
      settings: { apiKeyHelper: apiHelper },
    },
  },
  brewers: loaded.brewers,
  claude: join(sep, 'bin', 'claude'),
  sandbox: true,
  brewerEnv: { base: { PATH: '/bin' }, forced: {} },
};

/**
 * A batch whose attempt 2 ran on a backup, in the new session `taker` in the worktree of attempt 1,
 * and `foedrum resume` of it over fakes, with what that did: a cancelled batch, or with `waits` one
 * whose attempt 3 waits to go on with that session.
 */
const takenOver = (
  t: TestContext,
  env: Record<string, string>,
  {
    taker = { id: S2, agent: 'claude_api' },
    waits = false,
  }: { taker?: { id: string; agent: string }; waits?: boolean } = {},
) => {
  const store = openSqliteEventStore(':memory:');
  t.after(() => store.close());
  const log = createCommandLog({ store, recipes });
  log.issue({ kind: 'order', batchId: '21-1', order: { issue: 21 } }, t0);
  log.issue(
    { kind: 'route', batchId: '21-1', recipe: 'pint', reason: 'label', source: 'label' },
    t0,
  );
  const failed = { kind: 'failed', retryable: true, reason: 'tests fail' } as const;
  for (const event of [
    eventBuilders['step.started']({
      ...first,
      session: { id: S1, agent: 'claude_sub', worktree: pathOf(first) },
      worktree: {
        repo: 'acme/api',
        path: pathOf(first),
        branch: 'foedrum/21-1/plan/1',
        commit: '1'.repeat(40),
      },
    }),
    eventBuilders['step.finished']({ ...first, outcome: failed, movedOn: true }),
    eventBuilders['step.scheduled']({
      ...second,
      deadlineAt: '2026-10-22T13:00:00.000Z',
      retry: true,
    }),
    eventBuilders['step.started']({
      ...second,
      session: {
        ...taker,
        asked: 'claude_sub',
        worktree: pathOf(first),
        workingCopyOf: 1,
      },
    }),
    // The report of the run, without which no retry goes on with its session.
    eventBuilders['step.finished']({
      ...second,
      outcome: failed,
      program: { version: '2.1.400', model: 'api-model' },
    }),
    ...(waits
      ? [
          eventBuilders['step.scheduled']({
            ...first,
            attempt: 3,
            deadlineAt: '2026-10-22T14:00:00.000Z',
            retry: true,
          }),
        ]
      : []),
  ]) {
    store.withTransaction((tx) => tx.append(event));
  }
  if (!waits) log.issue({ kind: 'cancel', batchId: '21-1', by: 'ada', via: 'terminal' }, t0);

  const recreated: AttemptRef[] = [];
  const opened: { args: readonly string[]; cwd: string; leased: string[] }[] = [];
  const written: { file: string; settings: object }[] = [];
  const shell: ResumeShell = {
    cwd: join(sep, 'brewery'),
    running: () => assert.fail('no running batch is taken over'),
    openStore: () => ({ ...store, close: () => {} }),
    setup: async () => ({ kind: 'ready', setup }),
    worktrees: async () => ({
      recreate: async (ref, commit) => {
        recreated.push(ref);
        return { path: pathOf(ref), branch: 'foedrum/21-1/plan/1', commit };
      },
      checkout: () => assert.fail('no Brewery order is resumed here'),
    }),
    ...claudeOnDisk,
    writeSettings: (file, settings) => {
      written.push({ file, settings });
    },
    writeSystemPrompt: () => {},
    terminal: { tty: true },
    env: { TERM: 'xterm-256color', ...env },
    platform: 'linux',
    claude: async (_program, args, cwd) => {
      const leased = store.currentLeases(t0).map((lease) => lease.attemptKey);
      opened.push({ args, cwd, leased });
      return 0;
    },
    now: () => t0,
    heartbeat: () => () => {},
    say: () => {},
    pid: 4242,
  };
  return { shell, recreated, opened, written };
};

describe('foedrum resume of a session that took over a worktree', () => {
  it('opens it in that worktree, recreated as the attempt that made it', async (t) => {
    const { shell, recreated, opened } = takenOver(t, {});

    const result = await runResume({ batch: '21-1' }, shell);

    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepStrictEqual(recreated, [first]);
    assert.deepStrictEqual(
      opened.map(({ cwd, args }) => [cwd, args.includes(S2)]),
      [[pathOf(first), true]],
    );
  });

  it('opens it with the model, the login settings and the claim of its own attempt', async (t) => {
    const { shell, opened, written } = takenOver(t, {});

    const result = await runResume({ batch: '21-1', step: 'plan#2' }, shell);

    assert.equal(result.exitCode, 0, result.stderr);
    const args = opened[0]?.args ?? [];
    assert.equal(args[args.indexOf('--model') + 1], 'api-model');
    assert.deepStrictEqual(opened[0]?.leased, [attemptKey.encode(second)]);
    const [settings] = written;
    assert.equal(settings?.file, join(workRoot, 'attempt-settings', '21-1', 'plan', '2.json'));
    const login = settings?.settings as { apiKeyHelper?: string } | undefined;
    assert.equal(login?.apiKeyHelper, apiHelper);
  });

  /** Runs `foedrum resume` of `step` while another process holds the lease of each of `keys`. */
  const resumeBeside = async (t: TestContext, step: string, keys: readonly string[]) => {
    const { shell, opened } = takenOver(t, {});
    const store = shell.openStore('');
    assert.ok(store);
    const expiresAt = new Date(t0.getTime() + 60_000);
    for (const key of keys) {
      store.withTransaction((tx) => tx.putLease({ attemptKey: key, owner: 'resume-1', expiresAt }));
    }
    return { result: await runResume({ batch: '21-1', step }, shell), opened };
  };

  for (const [step, held] of [
    ['plan#1', second],
    ['plan#2', first],
  ] as const) {
    it(`refuses ${step} while plan#${held.attempt} is open in the same worktree`, async (t) => {
      const { result, opened } = await resumeBeside(t, step, [attemptKey.encode(held)]);

      assert.equal(result.exitCode, 1);
      assert.equal(
        result.stderr,
        `foedrum resume: attempt ${step} of batch 21-1 runs in a worktree that is open in resume-1 until 2026-10-22T12:01:00.000Z\n`,
      );
      assert.deepStrictEqual(opened, []);
    });
  }

  it('opens it beside a lease of another worktree', async (t) => {
    // Another batch's attempt with the number of the one that made this worktree.
    const elsewhere = attemptKey.encode({ ...first, batchId: '22-1' });

    const { result, opened } = await resumeBeside(t, 'plan#2', [elsewhere]);

    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(opened.length, 1);
  });

  it('names that attempt in the line to run outside a Claude Code session', async (t) => {
    const { shell, opened } = takenOver(t, { CLAUDE_CODE_CHILD_SESSION: '1' });

    const result = await runResume({ batch: '21-1' }, shell);

    assert.match(result.stdout, /foedrum resume 21 plan#2\n$/);
    assert.deepStrictEqual(opened, []);
  });
});

describe('foedrum resume of a running batch whose session took over a worktree', () => {
  it('looks for the session with the program of the attempt that started it', async (t) => {
    const { agent, looked } = sessionAgent();
    knowSecondAgent(t, agent);
    // Attempt 1, on claude, made the worktree; attempt 2, on another kind of agent, took it over.
    const { shell } = takenOver(
      t,
      {},
      { taker: { id: OTHER_ID, agent: 'other_sub' }, waits: true },
    );
    const programs: string[] = [];
    const taken: { batchId: string; stepId: string }[] = [];

    const result = await runResume(
      { batch: '21-1' },
      {
        ...shell,
        agents: () => ({ claude_sub: claudeModels({}), other_sub: otherModels() }),
        programPath: (name) => {
          programs.push(name);
          return `/opt/${name}`;
        },
        running: async (request) => {
          taken.push(request);
          return { exitCode: 0, stdout: '', stderr: '' };
        },
      },
    );

    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepStrictEqual({ programs, looked }, { programs: ['other'], looked: [OTHER_ID] });
    assert.deepStrictEqual(taken, [{ batchId: '21-1', stepId: 'plan' }]);
  });

  it('names that attempt where its session is not on this machine', async (t) => {
    const { shell } = takenOver(t, {}, { waits: true });
    const disk = { home: sep, folders: () => [], exists: () => false };

    const result = await runResume({ batch: '21-1' }, { ...shell, disk });

    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /the session 7c9e6679-\S+ of 21-1 plan#2 is not on this machine/);
  });
});
