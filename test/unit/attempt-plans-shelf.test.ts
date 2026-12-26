// What the attempt plans ask the shelf: the batch's repository and commit with every lookup, and the
// text of each lens a brewer reads. The order's text, the files and git are fakes.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { fold } from '../../src/engine/fold.ts';
import type { StepBrewers } from '../../src/engine/recipe-files.ts';
import { shelfOf } from '../../src/engine/shelf.ts';
import type { Event } from '../../src/schemas/events.ts';
import { brewerText, recipeText, writerFile } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import {
  assertAllAsked,
  type Lookup,
  lensFile,
  loadedFrom,
  recordedBrewers,
  tastedRecipe,
  tasterFile,
} from '../helpers/shelf.ts';

const HEAD = 'd'.repeat(40);
const worktree = join('/work', 'plan-1');
const folder = join('/work', 'brewery-orders', 'b1', 'plan', '1');
const session = { id: '0f8fad5b-d9cb-469f-a165-70867728950e', agent: 'claude_sub' };

// `pale` plans; `stout` brews and then tastes its change.
const files = {
  recipes: [
    { path: 'recipes/pale.jsonc', text: recipeText('pale', [brewerStep('plan', 'planner')]) },
    tastedRecipe('stout', 'brewmaster', 'diff/malt'),
  ],
  brewers: [
    writerFile('brewmaster'),
    {
      path: 'brewers/planner.md',
      text: brewerText('planner', {
        inputs: [
          { name: 'order', from: 'order' },
          { name: 'focus', from: 'lens:diff/house' },
        ],
      }),
    },
    tasterFile,
  ],
  lenses: [lensFile('diff/malt', 'Mind the malt.\n'), lensFile('diff/house', 'Mind the house.\n')],
};

const repositories = [
  { repo: 'acme/web', base: 'origin/main' },
  { repo: 'acme/api', base: 'origin/main' },
];

const plansOver = (events: readonly Event[], brewers: StepBrewers, listed = repositories) =>
  createAttemptPlans({
    state: () => fold([...events]),
    brewers,
    models: claudeModels({ standard: 'claude-sonnet-5-5' }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot: join('/root'),
    env: { base: { PATH: '/usr/bin' }, forced: {} },
    platform: 'linux',
    orderText: async () => 'Add a --json flag.',
    orderComments: async () => [],
    repositories: listed,
    git: async () => ({ code: 0, stdout: `${HEAD}\n`, stderr: '' }),
    files: { read: () => ({ kind: 'text', text: '# Plan' }), makeFolder: () => {} },
  });

const attemptOf = (stepId: string) => ({ batchId: 'b1', stepId, attempt: 1 });

/**
 * The batch b1 ordered as `order` says, its attempt of `stepId` started as `started` says, on the
 * recipe that has the step.
 */
const startedAs = (
  stepId: 'plan' | 'taste',
  order: Partial<Extract<Event, { type: 'batch.ordered' }>>,
  started: Partial<Extract<Event, { type: 'step.started' }>> = {
    session: { ...session, worktree },
    worktree: { repo: 'acme/api', path: worktree, branch: 'foedrum/b1/x/1', commit: HEAD },
  },
): Event[] => [
  eventBuilders['batch.ordered'](order),
  recipeChosenBy.label({ recipe: stepId === 'plan' ? 'pale' : 'stout' }),
  eventBuilders['step.scheduled']({ stepId }),
  eventBuilders['step.started']({ stepId, ...started }),
];

/** Every lookup that planning the attempt of the step `plan` after `events` makes. */
const lookupsOf = async (
  events: readonly Event[],
  listed = repositories,
): Promise<readonly Lookup[]> => {
  const lookups: Lookup[] = [];
  const shelf = shelfOf(loadedFrom(files));
  const plans = plansOver(events, recordedBrewers(shelf.brewers, lookups), listed);
  const ref = attemptOf('plan');
  await plans.plan({ ref, limits: plans.limits(ref) });
  plans.outDoc(ref);
  // Both the brewer and the lens it reads were asked for, so neither passes unasked.
  assert.ok(lookups.some(({ of }) => of === 'brewer'));
  assert.ok(lookups.some(({ of, name }) => of === 'lens' && name === 'diff/house'));
  return lookups;
};

describe('createAttemptPlans: what it asks the shelf with', () => {
  it("asks a claimed pull request's brewer and lens with its repository and the head it recorded", async () => {
    const events = startedAs('plan', {
      order: { issue: 7, repo: 'acme/api' },
      claimedPullRequest: { head: HEAD, base: 'main', author: 'ada' },
    });
    assertAllAsked(await lookupsOf(events), { repo: 'acme/api', commit: HEAD });
  });

  it("asks whether the recipe has the step a brewer's input names with the batch's repository and commit", async () => {
    const planner = {
      path: 'brewers/planner.md',
      text: brewerText('planner', {
        inputs: [
          { name: 'order', from: 'order' },
          { name: 'draft', from: 'step:draft' },
        ],
      }),
    };
    const brewers = [writerFile('brewmaster'), planner, tasterFile];
    const lookups: Lookup[] = [];
    const shelf = shelfOf(loadedFrom({ ...files, brewers }));
    const events = startedAs('plan', {
      order: { issue: 7, repo: 'acme/api' },
      claimedPullRequest: { head: HEAD, base: 'main', author: 'ada' },
    });
    const plans = plansOver(events, recordedBrewers(shelf.brewers, lookups));
    const ref = attemptOf('plan');
    await plans.plan({ ref, limits: plans.limits(ref) });
    assert.ok(lookups.some(({ of, name }) => of === 'has' && name === 'pale draft'));
    assertAllAsked(lookups, { repo: 'acme/api', commit: HEAD });
  });

  it('asks a planning step of a Brewery order with the one repository of its Brewery', async () => {
    const events = startedAs('plan', { order: { issue: 12 } });
    const only = [{ repo: 'acme/api', base: 'origin/main' }];
    assertAllAsked(await lookupsOf(events, only), { repo: 'acme/api' });
  });

  it('asks a planning step of a Brewery order over several repositories with no repository', async () => {
    const events = startedAs(
      'plan',
      { order: { issue: 12 } },
      {
        session: { ...session, worktree: folder },
        checkouts: [
          { repo: 'acme/web', path: join(folder, 'web'), commit: 'e'.repeat(40) },
          { repo: 'acme/api', path: join(folder, 'api'), commit: 'f'.repeat(40) },
        ],
      },
    );
    assertAllAsked(await lookupsOf(events), {});
  });
});

describe('createAttemptPlans: the text of a lens', () => {
  it("takes a step's lens and a brewer's lens input from the shelf, for a lens the loaded files lack", async () => {
    const shelf = shelfOf(loadedFrom(files));
    // The shelf's brewers, naming a lens no loaded file has, which only the shelf can give.
    const given: StepBrewers = {
      find: (recipe, stepId) => {
        const found = shelf.brewers.find(recipe, stepId);
        if (found === undefined) return undefined;
        const inputs = found.brewer.inputs.map((input) =>
          input.from.startsWith('lens:') ? { ...input, from: 'lens:diff/rye' } : input,
        );
        const step = found.lens === undefined ? {} : { lens: 'diff/rye' };
        return { ...found, ...step, brewer: { ...found.brewer, inputs } };
      },
      has: (recipe, stepId) => shelf.brewers.has(recipe, stepId),
      lens: (name) =>
        name === 'diff/rye'
          ? { name, path: 'lenses/diff/rye.md', text: 'Mind the rye.\n' }
          : shelf.brewers.lens(name),
    };
    const tagged = (input: string) =>
      new RegExp(
        `source="lens diff/rye, file lenses/diff/rye\\.md" name="${input}">\\nMind the rye\\.\\n`,
      );
    for (const [stepId, input] of [
      ['plan', 'focus'],
      ['taste', 'lens'],
    ] as const) {
      const plans = plansOver(startedAs(stepId, { order: { issue: 12, repo: 'acme/api' } }), given);
      const ref = attemptOf(stepId);
      const { prompt } = await plans.plan({ ref, limits: plans.limits(ref) });
      assert.match(prompt, tagged(input));
    }
  });
});
