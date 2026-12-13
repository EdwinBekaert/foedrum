// A batch that holds no path of its attempts (a state that never recorded one) gives a rebuild no
// commits the batch started at, and the rebuild still makes the inputs that do not read them.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { digestOf } from '../helpers/digest.ts';
import { attemptReadEvent, eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const deadlineAt = '2026-10-17T13:00:00.000Z';
const sessionId = ['0f8fad5b', 'd9cb', '469f', 'a165', '70867728950e'].join('-');
const ref = { batchId: '12-1', stepId: 'brew', attempt: 1 };

const loaded = loadRecipes({
  recipes: [
    {
      path: 'recipes/pale.jsonc',
      text: recipeText('pale', [brewerStep('brew', 'sampler')], { testFirst: false }),
    },
  ],
  brewers: [
    {
      path: 'brewers/sampler.md',
      text: brewerText('sampler', { inputs: [{ name: 'order', from: 'order' }] }),
    },
  ],
});
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));

describe('a rebuild of a batch without a path', () => {
  it('makes the order as the fresh attempt read it', async () => {
    const events: Event[] = [
      eventBuilders['batch.ordered']({
        batchId: '12-1',
        order: { issue: 12 },
        routeBy: deadlineAt,
      }),
      recipeChosenBy.label({ batchId: '12-1', recipe: 'pale', reason: 'label' }),
      eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
      eventBuilders['step.started']({
        ...ref,
        at: '2026-10-15T10:00:00.000Z',
        session: { id: sessionId, agent: 'claude_sub', worktree: join('/work', 'brew-1') },
        worktree: {
          repo: 'acme/api',
          path: join('/work', 'brew-1'),
          branch: 'foedrum/12-1/brew/1',
          commit: 'c'.repeat(40),
        },
      }),
    ];
    let pathless = false;
    const plans = createAttemptPlans({
      state: () => {
        const state = fold(events);
        return pathless
          ? {
              ...state,
              batches: new Map(
                [...state.batches].map(([id, { path: _path, ...batch }]) => [id, batch]),
              ),
            }
          : state;
      },
      brewers: loaded.brewers,
      models: claudeModels({ standard: 'claude-sonnet-5-5' }),
      repoTools: () => [],
      clone: (repo) => join('/clones', repo),
      sandbox: false,
      workRoot: join('/root'),
      env: { base: {}, forced: {} },
      platform: 'linux',
      orderText: async () => 'Add a --json flag.',
      orderComments: async () => [],
      files: { read: () => ({ kind: 'missing' }), makeFolder: () => {} },
      random: () => Buffer.alloc(16, 1),
    });
    const fresh = await plans.plan({ ref, limits: plans.limits(ref) });
    events.push(
      attemptReadEvent({ ...ref, at: '2026-10-15T11:00:00.000Z', ...fresh.read }),
      eventBuilders['step.finished']({ ...ref, at: '2026-10-15T11:00:00.000Z' }),
    );
    pathless = true;
    const rebuilt = await plans.rebuildInputs(ref);
    assert.deepEqual(
      rebuilt.flatMap(({ name, text }) =>
        name === undefined ? [] : [{ name, digest: digestOf(text) }],
      ),
      fresh.read?.inputs,
    );
  });
});
