// `foedrum resume` of an attempt whose session took over the worktree of an earlier attempt: that
// worktree is recreated and the session opens in it. An in-memory event store, a fake worktree
// manager and a fake claude. No process starts.

import assert from 'node:assert/strict';
import { join, sep } from 'node:path';
import { describe, it } from 'node:test';
import { type ResumeSetup, type ResumeShell, runResume } from '../../src/cli/resume.ts';
import type { ServeRepository } from '../../src/cli/serve-config.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { AttemptRef } from '../../src/workspace/attempt-worktrees.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { claudeOnDisk } from '../helpers/session-agent.ts';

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
const setup: ResumeSetup = {
  workRoot,
  repositories: [repository],
  models: claudeModels({ standard: 'claude-sonnet-5-5' }),
  brewers: loaded.brewers,
  claude: join(sep, 'bin', 'claude'),
  sandbox: true,
  brewerEnv: { base: { PATH: '/bin' }, forced: {} },
};

describe('foedrum resume of a session that took over a worktree', () => {
  it('opens it in that worktree, recreated as the attempt that made it', async (t) => {
    const store = openSqliteEventStore(':memory:');
    t.after(() => store.close());
    const log = createCommandLog({ store, recipes });
    log.issue({ kind: 'order', batchId: '21-1', order: { issue: 21 } }, t0);
    log.issue(
      { kind: 'route', batchId: '21-1', recipe: 'pint', reason: 'label', source: 'label' },
      t0,
    );
    const session = (attempt: AttemptRef, id: string, more: object) =>
      eventBuilders['step.started']({
        ...attempt,
        session: { id, agent: 'claude_sub', worktree: pathOf(first), ...more },
        ...(attempt === first
          ? {
              worktree: {
                repo: 'acme/api',
                path: pathOf(first),
                branch: 'foedrum/21-1/plan/1',
                commit: '1'.repeat(40),
              },
            }
          : {}),
      });
    const failed = { kind: 'failed', retryable: true, reason: 'tests fail' } as const;
    for (const event of [
      session(first, S1, {}),
      eventBuilders['step.finished']({ ...first, outcome: failed, movedOn: true }),
      eventBuilders['step.scheduled']({
        ...second,
        deadlineAt: '2026-10-22T13:00:00.000Z',
        retry: true,
      }),
      session(second, S2, { workingCopyOf: 1 }),
      eventBuilders['step.finished']({ ...second, outcome: failed }),
    ]) {
      store.withTransaction((tx) => tx.append(event));
    }
    log.issue({ kind: 'cancel', batchId: '21-1', by: 'ada', via: 'terminal' }, t0);

    const recreated: AttemptRef[] = [];
    const opened: { args: readonly string[]; cwd: string }[] = [];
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
      writeSettings: () => {},
      writeSystemPrompt: () => {},
      terminal: { tty: true },
      env: { TERM: 'xterm-256color' },
      platform: 'linux',
      claude: async (_program, args, cwd) => {
        opened.push({ args, cwd });
        return 0;
      },
      now: () => t0,
      heartbeat: () => () => {},
      say: () => {},
      pid: 4242,
    };

    const result = await runResume({ batch: '21-1' }, shell);

    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepStrictEqual(recreated, [first]);
    assert.deepStrictEqual(
      opened.map(({ cwd, args }) => [cwd, args.includes(S2)]),
      [[pathOf(first), true]],
    );
  });
});
