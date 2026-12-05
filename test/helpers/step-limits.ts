// The limits the plan gives an attempt of a step, for tests of what the runner settles an attempt
// by (ADR 0074, ADR 0435): the real `createAttemptPlans` on the default recipes, over the batch `b1`
// the events fold to.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes, type StepBrewers } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { claudeModels } from './models.ts';

const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));

/** The default recipes' brewers, which `stepLimits` reads unless it is given others. */
export const recipeBrewers: StepBrewers = loaded.brewers;

/**
 * The limits the plan gives attempt `attempt` of `stepId` in the batch `events` fold to, with the
 * recipes' brewers or `brewers` instead.
 */
export const stepLimits = (
  events: readonly Event[],
  stepId: string,
  attempt: number,
  brewers: StepBrewers = recipeBrewers,
) =>
  createAttemptPlans({
    state: () => fold([...events]),
    brewers,
    models: claudeModels({ standard: 'claude-sonnet-5-5', strong: 'claude-sonnet-5-5' }),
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
  }).limits({ batchId: 'b1', stepId, attempt });
