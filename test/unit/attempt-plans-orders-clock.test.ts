// The `orders` input of an attempt told no clock (#1733): the plan counts the 30 days an ended order
// stays listed from the machine's own time.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { cancelledAt, claimed, issueChecked } from '../helpers/claimed-orders.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const worktree = join('/work', 'brew-1');
const sessionId = ['00000000', '0000', '4000', '8000', '000000000001'].join('-');
const day = 24 * 60 * 60 * 1000;
const daysAgo = (days: number): string => new Date(Date.now() - days * day).toISOString();

const loaded = loadRecipes({
  recipes: [
    {
      path: 'recipes/pale.jsonc',
      text: recipeText('pale', [
        brewerStep('brew', 'brewmaster', { model: 'strong', effort: 'larger' }),
      ]),
    },
  ],
  brewers: [
    {
      path: 'brewers/brewmaster.md',
      text: brewerText('brewmaster', {
        output: { doc: 'brew.md', schema: 'outDoc' },
        tools: { allow: ['Read', 'Write'] },
        inputs: [
          { name: 'order', from: 'order' },
          { name: 'orders', from: 'orders' },
        ],
      }),
    },
  ],
});

const ref = { batchId: 'web-7', stepId: 'brew', attempt: 1 };

describe('the orders input of an attempt with no clock given', () => {
  it("lists an order that ended a day ago and not one that ended 60 days ago, by the machine's time", async () => {
    const events = [
      ...claimed('web-7', 7, 19),
      recipeChosenBy.label({ batchId: 'web-7', recipe: 'pale', reason: 'label' }),
      eventBuilders['step.scheduled']({ ...ref, deadlineAt: '2099-01-01T00:00:00.000Z' }),
      eventBuilders['step.started']({
        ...ref,
        session: { id: sessionId, agent: 'claude_sub', worktree },
        worktree: {
          repo: 'acme/web',
          path: worktree,
          branch: 'foedrum/web-7/brew/1',
          commit: 'c'.repeat(40),
        },
      }),
      ...claimed('web-8', 8, 20),
      issueChecked('web-8', daysAgo(90)),
      cancelledAt('web-8', daysAgo(1)),
      ...claimed('web-9', 9, 21),
      cancelledAt('web-9', daysAgo(60)),
    ];
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const { prompt } = await createAttemptPlans({
      state: () => fold(events),
      brewers: loaded.brewers,
      models: claudeModels({ standard: 'claude-sonnet-5-5', strong: 'claude-sonnet-5-5' }),
      repoTools: () => [],
      clone: (repo) => join('/clones', repo),
      sandbox: false,
      workRoot: join('/root'),
      env: { base: {}, forced: {} },
      platform: 'linux',
      orderText: async () => 'Checkout throws on an empty cart.',
      orderComments: async () => [],
      files: { read: () => ({ kind: 'missing' }), makeFolder: () => {} },
      random: () => Buffer.from('ab'.repeat(16), 'hex'),
      orderParts: async () => [],
    }).plan({
      ref,
      limits: { outDoc: { file: 'brew.md', schema: OutDocFrontmatter } },
    });
    assert.match(prompt, /acme\/web#8/);
    assert.doesNotMatch(prompt, /acme\/web#9/);
  });
});
