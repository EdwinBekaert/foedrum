// `foedrum resume` claims its attempt in a write transaction (#1623): the whole log is folded
// before it, and inside it only the events committed since are read, so the write lock is not held
// for the length of a fold.

import assert from 'node:assert/strict';
import { join, sep } from 'node:path';
import { describe, it } from 'node:test';
import { type ResumeSetup, type ResumeShell, runResume } from '../../src/cli/resume.ts';
import type { ServeRepository } from '../../src/cli/serve-config.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { claudeOnDisk } from '../helpers/session-agent.ts';

const cwd = join(sep, 'brewery');
const workRoot = join(sep, 'work-root');
const t0 = new Date('2026-10-22T12:00:00.000Z');
const session = '0f8fad5b-d9cb-469f-a165-70867728950e';

const loaded = loadRecipes({
  recipes: [
    {
      path: 'recipes/pint.jsonc',
      text: recipeText('pint', [brewerStep('plan', 'planner'), brewerStep('implement', 'planner')]),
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

describe('foedrum resume claim (#1623)', () => {
  it('folds the whole log before its write transaction and reads only the tail inside it', async () => {
    const store = openSqliteEventStore(':memory:');
    try {
      const log = createCommandLog({
        store,
        recipes: fakeRecipes({
          pint: fakeRecipe({ steps: ['plan', 'implement'], maxAttempts: 1 }),
        }),
      });
      const folder = join(workRoot, 'attempts', '21-1', 'implement', '1');
      for (const command of [
        { kind: 'order', batchId: '21-1', order: { issue: 21 } },
        { kind: 'route', batchId: '21-1', recipe: 'pint', reason: 'label', source: 'label' },
        {
          kind: 'record',
          event: eventBuilders['step.started']({
            at: '2026-10-15T12:00:00.000Z',
            batchId: '21-1',
            stepId: 'plan',
            attempt: 1,
            session: { id: session, agent: 'claude_sub', worktree: folder },
            worktree: {
              repo: 'acme/api',
              path: folder,
              branch: 'foedrum/21-1',
              commit: 'a'.repeat(40),
            },
          }),
        },
        {
          kind: 'finish',
          batchId: '21-1',
          stepId: 'plan',
          attempt: 1,
          ending: { kind: 'failed', retryable: false, reason: 'tests fail' },
        },
      ] as const) {
        assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
      }
      const last = store.eventsAfter(0).at(-1)?.id ?? 0;
      assert.ok(last > 1, 'the log holds several events');

      let inside = false;
      const reads: { after: number; inside: boolean }[] = [];
      const watched = {
        ...store,
        close: () => {},
        eventsAfter: (after: number) => {
          reads.push({ after, inside });
          return store.eventsAfter(after);
        },
        withTransaction: <T>(fn: Parameters<typeof store.withTransaction<T>>[0]): T => {
          inside = true;
          try {
            return store.withTransaction(fn);
          } finally {
            inside = false;
          }
        },
      };
      const shell: ResumeShell = {
        cwd,
        running: () => assert.fail('no running batch is taken over'),
        openStore: () => watched,
        setup: async () => ({ kind: 'ready', setup }),
        worktrees: async () => ({
          recreate: async (_ref, at) => ({ path: folder, branch: 'foedrum/21-1', commit: at }),
          checkout: () => assert.fail('no Brewery order is resumed here'),
        }),
        ...claudeOnDisk,
        writeSettings: () => {},
        writeSystemPrompt: () => {},
        terminal: { tty: true },
        env: {},
        platform: 'linux',
        claude: async () => 0,
        now: () => t0,
        heartbeat: () => () => {},
        say: () => {},
        pid: 4242,
      };
      const result = await runResume({ batch: '21-1' }, shell);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepStrictEqual(
        reads.filter((read) => !read.inside).map((read) => read.after),
        [0],
      );
      assert.deepStrictEqual(
        reads.filter((read) => read.inside).map((read) => read.after),
        [last],
      );
    } finally {
      store.close();
    }
  });
});
