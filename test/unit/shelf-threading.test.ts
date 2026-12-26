// What the readers of a batch's recipe do where there is nothing to ask the shelf for: a
// foedrum.jsonc with no repositories, a batch or an attempt with no recipe, a lens nobody has.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { checkSlots } from '../../src/engine/check-slots.ts';
import { decide } from '../../src/engine/decide.ts';
import { fold, foldedBatch } from '../../src/engine/fold.ts';
import { configuredRepositories, shelfOf } from '../../src/engine/shelf.ts';
import type { Event } from '../../src/schemas/events.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { handDrivenRun } from '../helpers/hand-driven.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { lensFile, loadedFrom } from '../helpers/shelf.ts';

const t0 = new Date('2026-12-24T12:00:00.000Z');
const inAnHour = new Date(t0.getTime() + 3_600_000).toISOString();
const recipes = fakeRecipes({
  checked: fakeRecipe({ steps: ['green'], checks: ['green'] }),
});
const ordered = eventBuilders['batch.ordered']({
  batchId: 'b1',
  order: { issue: 1 },
  routeBy: inAnHour,
});
const scheduled = eventBuilders['step.scheduled']({
  batchId: 'b1',
  stepId: 'green',
  attempt: 1,
  deadlineAt: inAnHour,
});

describe('the shelf: where there is nothing to ask for', () => {
  it('names no repository for a foedrum.jsonc with none', () => {
    assert.deepStrictEqual(configuredRepositories({}), []);
  });

  it('counts no check slot for a step of a batch with no recipe', () => {
    const batch = foldedBatch(fold([ordered]), 'b1');
    assert.equal(checkSlots(recipes, 1)?.isCheck(batch, 'green'), false);
  });

  it("gives a check that recorded no recipe the deadline of its batch's recipe", () => {
    const events: Event[] = [
      ordered,
      scheduled,
      recipeChosenBy.label({ batchId: 'b1', recipe: 'checked', reason: 'label' }),
    ];
    const slot = { kind: 'check_slot', batchId: 'b1', stepId: 'green', attempt: 1 } as const;
    const context = { now: t0, reminderMs: 3_600_000, routingMs: 3_600_000, recipes };
    const decision = decide(fold(events), slot, context);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  });

  it('runs the attempt of a batch with no recipe as a brewer’s, no action and no session', async () => {
    const run = await handDrivenRun({ t0, recipes });
    try {
      run.store.withTransaction((tx) => {
        tx.append(ordered);
        tx.append(scheduled);
      });
      await run.tick();
      assert.equal(run.count(), 1);
    } finally {
      run.close();
    }
  });

  it('fails a plan whose brewer reads a lens nobody has, naming the input', async () => {
    const files = {
      recipes: [
        {
          path: 'recipes/pale.jsonc',
          text: recipeText('pale', [brewerStep('plan', 'planner')]),
        },
      ],
      brewers: [
        {
          path: 'brewers/planner.md',
          text: brewerText('planner', {
            inputs: [
              { name: 'order', from: 'order' },
              { name: 'focus', from: 'lens:diff/house' },
            ],
          }),
        },
      ],
      lenses: [lensFile('diff/house', 'Mind the house.\n')],
    };
    const shelf = shelfOf(loadedFrom(files));
    const worktree = join('/work', 'plan-1');
    const events: Event[] = [
      eventBuilders['batch.ordered']({ order: { issue: 12, repo: 'acme/api' } }),
      recipeChosenBy.label({ recipe: 'pale' }),
      eventBuilders['step.scheduled']({ stepId: 'plan' }),
      eventBuilders['step.started']({
        stepId: 'plan',
        session: { id: '0f8fad5b-d9cb-469f-a165-70867728950e', agent: 'claude_sub', worktree },
        worktree: {
          repo: 'acme/api',
          path: worktree,
          branch: 'foedrum/b1/x/1',
          commit: 'd'.repeat(40),
        },
      }),
    ];
    const plans = createAttemptPlans({
      state: () => fold(events),
      brewers: { ...shelf.brewers, lens: () => undefined },
      models: claudeModels({ standard: 'claude-sonnet-5-5' }),
      repoTools: () => [],
      clone: (repo) => join('/clones', repo),
      sandbox: false,
      workRoot: join('/root'),
      env: { base: { PATH: '/usr/bin' }, forced: {} },
      platform: 'linux',
      orderText: async () => 'Add a --json flag.',
      orderComments: async () => [],
      repositories: [{ repo: 'acme/api', base: 'origin/main' }],
      git: async () => ({ code: 0, stdout: `${'d'.repeat(40)}\n`, stderr: '' }),
      files: { read: () => ({ kind: 'text', text: '# Plan' }), makeFolder: () => {} },
    });
    const ref = { batchId: 'b1', stepId: 'plan', attempt: 1 };
    await assert.rejects(
      plans.plan({ ref, limits: plans.limits(ref) }),
      /the input "focus" has no lens:diff\/house/,
    );
  });
});
