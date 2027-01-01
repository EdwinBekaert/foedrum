// A resume on a backup gets leave to switch the account only on the version claude is known to
// report now.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const deadlineAt = '2026-10-17T13:00:00.000Z';
const sessionId = ['0f8fad5b', 'd9cb', '469f', 'a165', '70867728950e'].join('-');
const first = { batchId: '12-1', stepId: 'implement', attempt: 1 };
const second = { ...first, attempt: 2 };
const worktree = {
  repo: 'acme/api',
  path: join('/work', 'implement-1'),
  branch: 'foedrum/12-1/implement/1',
  commit: 'c'.repeat(40),
};
const block = claudeModels({ standard: 'claude-sonnet-5-5' });

const events = [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'pale', reason: 'label' }),
  eventBuilders['step.scheduled']({ ...first, deadlineAt }),
  eventBuilders['step.started']({
    ...first,
    session: { id: sessionId, agent: 'claude_sub', worktree: worktree.path },
    worktree,
  }),
  eventBuilders['step.finished']({
    ...first,
    outcome: { kind: 'failed', retryable: true, reason: 'out of credit' },
    program: { version: '2.1.350', model: 'claude-sonnet-5-5' },
    movedOn: true,
  }),
  eventBuilders['step.scheduled']({ ...second, deadlineAt, retry: true }),
  eventBuilders['step.started']({
    ...second,
    session: {
      id: sessionId,
      agent: 'claude_api',
      asked: 'claude_sub',
      resumes: sessionId,
      worktree: worktree.path,
    },
  }),
];

const planOf = (claudeVersion?: () => Promise<string>) => {
  const loaded = loadRecipes({
    recipes: [
      {
        path: 'recipes/pale.jsonc',
        text: recipeText('pale', [brewerStep('implement', 'cellarman')], { testFirst: false }),
      },
    ],
    brewers: [{ path: 'brewers/cellarman.md', text: brewerText('cellarman') }],
  });
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  return createAttemptPlans({
    state: () => fold(events),
    brewers: loaded.brewers,
    models: block,
    agents: { claude_sub: { ...block, backup: 'claude_api' }, claude_api: block },
    ...(claudeVersion === undefined ? {} : { claudeVersion }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot: '/root',
    env: { base: {}, forced: {} },
    platform: 'linux',
    orderText: async () => 'Add a --json flag.',
    orderComments: async () => [],
    files: { read: () => ({ kind: 'missing' }), makeFolder: () => {} },
  }).plan({ ref: second, limits: { outDoc: { file: 'out.md', schema: OutDocFrontmatter } } });
};

describe('leave to switch the account on a resume on a backup', () => {
  it('is given when claude reports a version that takes it', async () => {
    const plan = await planOf(async () => '2.1.341');
    assert.equal(plan.call.session.kind, 'resume');
    assert.equal(plan.call.allowAccountSwitch, true);
  });

  it('is not given where nothing says which claude resumes', async () => {
    const plan = await planOf();
    assert.equal(plan.call.session.kind, 'resume');
    assert.equal(plan.call.allowAccountSwitch, undefined);
  });
});
