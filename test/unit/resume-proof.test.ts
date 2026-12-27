// `foedrum resume` of a prove attempt's session: the attempt's step has no brewer, so
// the brewer is the one of the attempt it proves, as the plan and the driver find it.

import assert from 'node:assert/strict';
import { join, sep } from 'node:path';
import { describe, it } from 'node:test';
import { type ResumeSetup, type ResumeShell, runResume } from '../../src/cli/resume.ts';
import type { ServeRepository } from '../../src/cli/serve-config.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, proofChosenEvent, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { claudeOnDisk } from '../helpers/session-agent.ts';

const cwd = join(sep, 'brewery');
const workRoot = join(sep, 'work-root');
const session = '0f8fad5b-d9cb-469f-a165-70867728950e';

// Recipe first brews with the planner; recipe learn proves what its cropper proposed, in a prove
// step that has no brewer.
const loaded = loadRecipes({
  recipes: [
    { path: 'recipes/first.jsonc', text: recipeText('first', [brewerStep('brew', 'planner')]) },
    {
      path: 'recipes/learn.jsonc',
      text: recipeText('learn', [
        brewerStep('crop', 'cropper', { chooses: 'proposals' }),
        { id: 'prove', prove: 'crop' },
      ]),
    },
  ],
  brewers: [
    { path: 'brewers/planner.md', text: brewerText('planner') },
    {
      path: 'brewers/cropper.md',
      text: brewerText('cropper', { output: { doc: 'crop.md', schema: 'learningList' } }),
    },
  ],
});
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));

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
  brewerEnv: { base: { PATH: '/bin' }, forced: { GIT_TERMINAL_PROMPT: '0' } },
};

const worktree = (batchId: string, stepId: string) => ({
  repo: 'acme/api',
  path: join(workRoot, 'attempts', batchId, stepId, '1'),
  branch: `foedrum/${batchId}/${stepId}/1`,
  commit: 'a'.repeat(40),
});

/** Batch 12-1 brewed in recipe first; batch 13-1 proved that attempt in recipe learn, and ended. */
const store = (sourceRecipe: 'chosen' | 'none' = 'chosen') => {
  const opened = openSqliteEventStore(':memory:');
  const source = { batchId: '12-1', stepId: 'brew', attempt: 1 };
  const proof = { batchId: '13-1', stepId: 'prove', attempt: 1 };
  opened.withTransaction((tx) => {
    for (const event of [
      eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 } }),
      ...(sourceRecipe === 'chosen'
        ? [recipeChosenBy.label({ batchId: '12-1', recipe: 'first', reason: 'label' })]
        : []),
      eventBuilders['step.scheduled'](source),
      eventBuilders['step.started'](source),
      eventBuilders['step.finished'](source),
      eventBuilders['batch.ordered']({ batchId: '13-1', order: { issue: 13 } }),
      recipeChosenBy.label({ batchId: '13-1', recipe: 'learn', reason: 'label' }),
      eventBuilders['step.scheduled'](proof),
      proofChosenEvent({ ...proof, source: { batch: '12-1', step: 'brew', attempt: 1 } }),
      eventBuilders['step.started']({
        ...proof,
        session: { id: session, agent: 'claude_sub', worktree: worktree('13-1', 'prove').path },
        worktree: worktree('13-1', 'prove'),
      }),
      eventBuilders['step.finished'](proof),
      eventBuilders['batch.cancelled']({ batchId: '13-1' }),
    ]) {
      tx.append(event);
    }
  });
  return opened;
};

const shellOver = (
  opened: ReturnType<typeof store>,
  started: { args: readonly string[]; cwd: string }[],
): ResumeShell => ({
  cwd,
  running: () => assert.fail('no running batch is taken over'),
  openStore: () => ({ ...opened, close: () => {} }),
  setup: async () => ({ kind: 'ready', setup }),
  worktrees: async () => ({
    recreate: async (ref, commit) => ({
      path: worktree(ref.batchId, ref.stepId).path,
      branch: `foedrum/${ref.batchId}/${ref.stepId}/1`,
      commit,
    }),
    checkout: () => assert.fail('no Brewery order is resumed here'),
  }),
  ...claudeOnDisk,
  writeSettings: () => {},
  writeSystemPrompt: () => {},
  terminal: { tty: true },
  env: {},
  platform: 'linux',
  claude: async (_program, args, folder) => {
    started.push({ args, cwd: folder });
    return 0;
  },
  now: () => new Date('2026-12-10T10:00:00.000Z'),
  heartbeat: () => () => {},
  say: () => {},
  pid: 4242,
});

describe('foedrum resume of a prove attempt (ADR 1192g)', () => {
  it('names the step, with no recipe, when the attempt it proves recorded none', async () => {
    const started: { args: readonly string[]; cwd: string }[] = [];
    const result = await runResume(
      { batch: '13-1', step: 'prove#1' },
      shellOver(store('none'), started),
    );
    assert.deepEqual(result, {
      exitCode: 1,
      stdout: '',
      stderr: 'foedrum resume: recipe  has no step brew\n',
    });
    assert.deepEqual(started, []);
  });

  it("opens the session of a prove attempt with the brewer of the attempt it proves, in the prove attempt's worktree", async () => {
    const started: { args: readonly string[]; cwd: string }[] = [];
    const shell = shellOver(store(), started);
    const result = await runResume({ batch: '13-1', step: 'prove#1' }, shell);
    assert.deepEqual(result, { exitCode: 0, stdout: '', stderr: '' });
    assert.deepEqual(
      started.map(({ cwd: ran }) => ran),
      [worktree('13-1', 'prove').path],
    );
    assert.ok(started[0]?.args.includes(session));
  });
});
