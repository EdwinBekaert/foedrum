// The shell of a resumed attempt is allowed the testChanged line its session was told to run (#1957):
// the session holds its inputs from its first attempt, so the resumed attempt's own inputs carry none.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const deadlineAt = '2026-10-17T13:00:00.000Z';
const sessionId = ['0f8fad5b', 'd9cb', '469f', 'a165', '70867728950e'].join('-');
const ref = { batchId: '12-1', stepId: 'implement', attempt: 1 };
const second = { ...ref, attempt: 2 };
const worktree = {
  repo: 'acme/api',
  path: join('/work', 'implement-1'),
  branch: 'foedrum/12-1/implement/1',
  commit: 'c'.repeat(40),
};
const limits = { outDoc: { file: 'out.md', schema: OutDocFrontmatter } };
const checks = {
  build: null,
  typecheck: null,
  lint: null,
  format: null,
  test: 'npm test',
  testChanged: 'node scripts/test-changed.ts --base {base} --merged {merged}',
};
const rule = `Bash(node scripts/test-changed.ts --base ${'c'.repeat(40)} --merged ${'c'.repeat(40)})`;

const resumedEvents = (): Event[] => [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'pale', reason: 'label' }),
  eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
  eventBuilders['step.started']({
    ...ref,
    session: { id: sessionId, agent: 'claude_sub', worktree: worktree.path },
    worktree,
  }),
  eventBuilders['step.finished']({
    ...ref,
    outcome: { kind: 'failed', retryable: true, reason: 'claude crashed' },
    program: { version: '2.1.301', model: 'claude-sonnet-5-5' },
  }),
  eventBuilders['step.scheduled']({ ...second, deadlineAt, retry: true }),
  eventBuilders['step.started']({
    ...second,
    session: {
      id: sessionId,
      agent: 'claude_sub',
      resumes: sessionId,
      worktree: join('/work', 'implement-1-again'),
    },
  }),
];

const planOf = (
  inputs: { name: string; from: string }[],
  repoChecks: Omit<typeof checks, 'testChanged'> & { testChanged?: string },
  attempt: typeof ref,
  all = resumedEvents(),
) => {
  const loaded = loadRecipes({
    recipes: [
      {
        path: 'recipes/pale.jsonc',
        text: recipeText('pale', [brewerStep('implement', 'cellarman')], { testFirst: false }),
      },
    ],
    brewers: [
      {
        path: 'brewers/cellarman.md',
        text: brewerText('cellarman', { inputs, tools: { allow: ['Read', 'Bash(npm test)'] } }),
      },
    ],
  });
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  return createAttemptPlans({
    state: () => fold(all),
    brewers: loaded.brewers,
    models: claudeModels({ standard: 'claude-sonnet-5-5' }),
    repoTools: () => [],
    repoChecks: () => repoChecks,
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot: '/root',
    env: { base: {}, forced: {} },
    platform: 'linux',
    orderText: async () => 'Add a --json flag.',
    orderComments: async () => [],
    files: { read: () => ({ kind: 'missing' }), makeFolder: () => {} },
  }).plan({ ref: attempt, limits });
};

const asksLine = [
  { name: 'order', from: 'order' },
  { name: 'testChanged', from: 'test-changed' },
];

describe('the shell of a resumed attempt (#1957)', () => {
  it('is allowed the line its session was told, though the attempt reads no input', async () => {
    const plan = await planOf(asksLine, checks, second);
    assert.equal(plan.call.session.kind, 'resume');
    assert.doesNotMatch(plan.prompt, /name="testChanged"/);
    assert.deepEqual(plan.permissions.allow, ['Read', 'Bash(npm test)', rule]);
  });

  it('is allowed the same line the first attempt of the session was', async () => {
    const plan = await planOf(asksLine, checks, ref, resumedEvents().slice(0, 4));
    assert.equal(plan.call.session.kind, 'new');
    assert.deepEqual(plan.permissions.allow, ['Read', 'Bash(npm test)', rule]);
  });

  it('gets no such rule when the brewer does not take the testChanged input', async () => {
    const plan = await planOf([{ name: 'order', from: 'order' }], checks, second);
    assert.deepEqual(plan.permissions.allow, ['Read', 'Bash(npm test)']);
  });

  it('gets no such rule when the repository has no testChanged line', async () => {
    const { testChanged: _, ...without } = checks;
    const plan = await planOf(asksLine, without, second);
    assert.deepEqual(plan.permissions.allow, ['Read', 'Bash(npm test)']);
  });
});
