// The attempt plans of a one-step recipe, `plan` run by a brewer `brewmaster`, over the batch `b1` the
// events fold to, for tests of the prompt and the limits a round of that step gets (ADR 0534).

import assert from 'node:assert/strict';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { brewerText, recipeText } from './brewery-files.ts';
import { claudeModels } from './models.ts';

const loaded = loadRecipes({
  recipes: [
    {
      path: 'recipes/ale.jsonc',
      text: recipeText(
        'ale',
        [{ id: 'plan', brewer: 'brewmaster' }, { action: 'openPullRequest' }],
        {
          testFirst: false,
        },
      ),
    },
  ],
  brewers: [{ path: 'brewers/brewmaster.md', text: brewerText('brewmaster') }],
});
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));

/** The plans of the batch `b1` the `events` fold to. */
export const brewmasterPlans = (events: readonly Event[]) =>
  createAttemptPlans({
    state: () => fold([...events]),
    brewers: loaded.brewers,
    models: claudeModels({ standard: 'claude-sonnet-5-5' }),
    repoTools: () => [],
    clone: (repo) => repo,
    sandbox: false,
    workRoot: '/root',
    env: { base: {}, forced: {} },
    platform: 'linux',
    orderText: async () => 'Add a --json flag.',
    orderComments: async () => [],
    files: { read: () => ({ kind: 'text', text: '' }), makeFolder: () => undefined },
    random: () => Buffer.alloc(32),
  });

/** The prompt attempt `attempt` of `plan` gets in the batch `events` fold to. */
export const promptOf = async (events: readonly Event[], attempt: number): Promise<string> => {
  const { prompt } = await brewmasterPlans(events).plan({
    ref: { batchId: 'b1', stepId: 'plan', attempt },
    limits: { outDoc: { file: 'brew.md', schema: OutDocFrontmatter } },
  });
  return prompt;
};
