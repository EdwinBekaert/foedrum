// A prove attempt reads the house-yeast rules at the commit its source's own worktree started at:
// a source that ran in a folder of checkouts has none, so a brewer that reads
// rules is refused, where a brewer that reads none is rebuilt there.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Lesson } from '../../src/schemas/lesson.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, proofChosenEvent, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { WHY } from '../helpers/rule-why.ts';

const deadlineAt = '2026-10-17T13:00:00.000Z';
const sessionId = ['0f8fad5b', 'd9cb', '469f', 'a165', '70867728950e'].join('-');
const hour = (h: number) => `2026-10-15T${String(h).padStart(2, '0')}:00:00.000Z`;
const commit = 'b'.repeat(40);
const proposal = 'poll-needs-a-deadline';
const proveRef = { batchId: 'b1', stepId: 'prove', attempt: 1 };

const loadedOf = (readsRules: boolean) => {
  const loaded = loadRecipes({
    recipes: [
      {
        path: 'recipes/amber.jsonc',
        text: recipeText('amber', [brewerStep('note', 'scribe')], { testFirst: false }),
      },
      {
        path: 'recipes/learn.jsonc',
        text: recipeText('learn', [
          brewerStep('crop', 'cropper', { chooses: 'proposals' }),
          { id: 'prove', prove: 'crop' },
        ]),
      },
    ],
    brewers: [
      {
        path: 'brewers/scribe.md',
        text: brewerText('scribe', {
          houseYeast: readsRules,
          inputs: [{ name: 'order', from: 'order' }],
        }),
      },
      {
        path: 'brewers/cropper.md',
        text: brewerText('cropper', { output: { doc: 'crop.md', schema: 'learningList' } }),
      },
    ],
  });
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  return loaded;
};

const lesson: Lesson = {
  id: proposal,
  text: 'A poll needs a deadline',
  kind: 'rule',
  sources: [{ batch: '12-1', step: 'note', attempt: 1 }],
  repo: 'acme/api',
  scope: { globs: ['src/**'] },
  ruleKind: 'semantic',
  recipe: 'amber',
  ...WHY,
};

/** note#1 of batch 12-1 ran in `where`, and the prove attempt of batch b1 runs it again. */
const events = (where: 'worktree' | 'checkouts'): Event[] => {
  const note = { batchId: '12-1', stepId: 'note', attempt: 1 };
  const folder = join('/work', 'brewery-orders', '12-1', 'note', '1');
  const tree = join('/work', 'note-1');
  const prove = join('/work', 'prove-1');
  return [
    eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
    recipeChosenBy.label({ batchId: '12-1', recipe: 'amber', reason: 'label' }),
    eventBuilders['step.scheduled']({ ...note, deadlineAt }),
    eventBuilders['step.started']({
      ...note,
      at: hour(9),
      session: {
        id: sessionId,
        agent: 'claude_sub',
        worktree: where === 'worktree' ? tree : folder,
      },
      ...(where === 'worktree'
        ? {
            worktree: {
              repo: 'acme/api',
              path: tree,
              branch: 'foedrum/12-1/note/1',
              commit,
            },
          }
        : { checkouts: [{ repo: 'acme/api', path: join(folder, 'api'), commit }] }),
    }),
    eventBuilders['step.finished']({ ...note, at: hour(10) }),
    eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 }, routeBy: deadlineAt }),
    recipeChosenBy.label({ batchId: 'b1', recipe: 'learn', reason: 'label' }),
    eventBuilders['step.scheduled']({ batchId: 'b1', stepId: 'crop', attempt: 1, deadlineAt }),
    eventBuilders['step.started']({ batchId: 'b1', stepId: 'crop', attempt: 1, at: hour(11) }),
    eventBuilders['step.finished']({
      batchId: 'b1',
      stepId: 'crop',
      attempt: 1,
      at: hour(11),
      outcome: {
        kind: 'needs_input',
        questions: [
          {
            q: 'Which of these should become rules?',
            options: [proposal, 'none'],
            recommended: 'none',
            whyBlocking: 'A person accepts a rule',
            lessons: [lesson],
            rules: [{ id: proposal, recipe: 'amber' }],
          },
        ],
      },
    }),
    eventBuilders['step.scheduled']({ ...proveRef, deadlineAt }),
    proofChosenEvent({
      ...proveRef,
      proposal,
      source: { batch: '12-1', step: 'note', attempt: 1 },
    }),
    eventBuilders['step.started']({
      ...proveRef,
      at: hour(12),
      session: { id: sessionId, agent: 'claude_sub', worktree: prove },
      worktree: { repo: 'acme/api', path: prove, branch: 'foedrum/b1/prove/1', commit },
    }),
  ];
};

const planOf = (all: Event[], readsRules: boolean) => {
  const plans = createAttemptPlans({
    state: () => fold(all),
    brewers: loadedOf(readsRules).brewers,
    models: claudeModels({ standard: 'claude-sonnet-5-5' }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot: join('/root'),
    env: { base: {}, forced: {} },
    platform: 'linux',
    orderText: async () => 'Add a --json flag.',
    orderComments: async () => [],
    // The change from the commit the batch started at to the one it ran at is empty: git is not asked.
    git: async () => ({ code: 0, stdout: '', stderr: '' }),
    houseYeast: { files: [], keptIn: () => 'brewery' },
    files: { read: () => ({ kind: 'missing' }), makeFolder: () => {} },
    random: () => Buffer.alloc(16, 1),
  });
  return plans.plan({ ref: proveRef, limits: plans.limits(proveRef) });
};

describe('a prove attempt of a source that ran in a folder of checkouts (ADR 1797a)', () => {
  it('refuses a brewer that reads the rules, which have no worktree of the source to be read at', async () => {
    await assert.rejects(
      planOf(events('checkouts'), true),
      /^Error: the brewer "scribe" gets inputs the engine adds to its list/,
    );
  });

  it('plans a brewer that reads none, in the folder its source ran in', async () => {
    const { prompt } = await planOf(events('checkouts'), false);
    assert.match(prompt, /Add a --json flag\./);
    assert.match(prompt, new RegExp(proposal));
  });

  it('plans a brewer that reads the rules when its source ran in a worktree of its own', async () => {
    const { prompt } = await planOf(events('worktree'), true);
    assert.match(prompt, /Add a --json flag\./);
  });
});
