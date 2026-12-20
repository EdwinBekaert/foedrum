// The rules the base holds in the learnings input of a cropper: it lists each rule of every layer
// with its text and layer, so it can propose merging, combining or retiring them, and only a
// brewer that asks for the learnings reads them. No process runs.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { layerOf } from '../helpers/cropper-clones.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { WHY } from '../helpers/rule-why.ts';

// Built at run time: a prompt's nonce is hexadecimal, and a literal of that length reads as a key.
const nonce = 'ab'.repeat(16);
const worktree = join('/work', 'brew-1');
const deadlineAt = '2026-10-17T13:00:00.000Z';
const at = '2026-10-15T12:00:00.000Z';
const sessionId = ['00000000', '0000', '4000', '8000', '000000000001'].join('-');

/** A rule file as the Brewery holds it: JSON frontmatter, then the rule. */
const ruleFile = (path: string, id: string, body: string, status = 'active') => ({
  path,
  text: `---\n${JSON.stringify({
    id,
    scope: {},
    kind: 'semantic',
    source: 'a review',
    ...WHY,
    created: '2026-01-01',
    status,
  })}\n---\n${body}\n`,
});

const files = [
  ruleFile('house-yeast/old-poll-rule.md', 'old-poll-rule', 'A poll names its deadline.'),
  ruleFile('house-yeast/gone-rule.md', 'gone-rule', 'A rule already retired.', 'retired'),
  ruleFile('house-yeast/acme/api/own-rule.md', 'own-rule', "A repository's own rule."),
];

const plansOf = (inputs: { name: string; from: string }[], given = true) => {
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
          inputs,
        }),
      },
    ],
  });
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  const events: Event[] = [
    eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
    recipeChosenBy.label({ batchId: '12-1', recipe: 'pale', reason: 'label' }),
    eventBuilders['step.scheduled']({ batchId: '12-1', stepId: 'brew', attempt: 1, deadlineAt }),
    eventBuilders['step.started']({
      batchId: '12-1',
      stepId: 'brew',
      attempt: 1,
      at,
      session: { id: sessionId, agent: 'claude_sub', worktree },
      worktree: {
        repo: 'acme/api',
        path: worktree,
        branch: 'foedrum/12-1/brew/1',
        commit: 'c'.repeat(40),
      },
    }),
  ];
  return createAttemptPlans({
    state: () => fold(events),
    brewers: loaded.brewers,
    models: claudeModels({ standard: 'claude-sonnet-5-5', strong: 'claude-sonnet-5-5' }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot: join('/root'),
    env: { base: {}, forced: {} },
    platform: 'linux',
    orderText: async () => 'Propose what the Brewery learned.',
    orderComments: async () => [],
    files: { read: () => ({ kind: 'missing' }), makeFolder: () => {} },
    random: () => Buffer.from(nonce, 'hex'),
    // Listed in another case than its folder, which GitHub's names allow.
    repositories: [{ repo: 'Acme/Api', base: 'origin/main' }],
    ...(given ? { houseYeast: { files, keptIn: () => 'brewery' as const } } : {}),
  });
};

const start = {
  ref: { batchId: '12-1', stepId: 'brew', attempt: 1 },
  limits: { outDoc: { file: 'brew.md', schema: OutDocFrontmatter } },
};

describe('the rules the base holds, in the learnings input (ADR 1189)', () => {
  const asked = [
    { name: 'order', from: 'order' },
    { name: 'learnings', from: 'learnings' },
  ];

  it('lists each active rule of the Brewery layer and of a Brewery-kept repository, each with its text and layer', async () => {
    const { prompt } = await plansOf(asked).plan(start);
    const layers = ['brewery', 'Acme/Api'];
    assert.equal(
      layerOf(prompt, 'old-poll-rule', 'A poll names its deadline.', layers),
      'brewery',
      prompt,
    );
    assert.equal(
      layerOf(prompt, 'own-rule', "A repository's own rule.", layers),
      'Acme/Api',
      prompt,
    );
    assert.doesNotMatch(prompt, /gone-rule/);
  });

  it('lists no rule when the driver gives the Brewery none', async () => {
    const { prompt } = await plansOf(asked, false).plan(start);
    assert.match(prompt, /What the batches of the store handed over/);
    assert.doesNotMatch(prompt, /Rules the base already holds/);
  });

  it('gives a brewer that asks for no learnings none of the rules (regression test)', async () => {
    const { prompt } = await plansOf([{ name: 'order', from: 'order' }]).plan(start);
    assert.doesNotMatch(prompt, /Rules the base already holds/);
  });
});
