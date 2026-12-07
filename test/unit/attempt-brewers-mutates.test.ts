// Which attempts the driver and `foedrum status` count toward the cap on check steps besides the
// check steps' own: those of a brewer that proposes mutants.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mutatesIn } from '../../src/cli/attempt-brewers.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const loaded = loadRecipes({
  recipes: [
    {
      path: 'recipes/probe.jsonc',
      text: recipeText('probe', [brewerStep('mutants', 'brett'), brewerStep('brew', 'builder')]),
    },
  ],
  brewers: [
    {
      path: 'brewers/brett.md',
      text: brewerText('brett', { output: { doc: 'mutants.md', schema: 'mutants' } }),
    },
    { path: 'brewers/builder.md', text: brewerText('builder', { access: 'write' }) },
  ],
});
assert.ok(loaded.valid, JSON.stringify(loaded));

const events: Event[] = [
  eventBuilders['batch.ordered']({
    batchId: '12-1',
    order: { issue: 12 },
    routeBy: '2026-10-17T13:00:00.000Z',
  }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'probe', reason: 'label' }),
];
const takes = mutatesIn(() => fold(events), loaded.brewers);
const ref = { batchId: '12-1', stepId: 'mutants', attempt: 1 };

describe('mutatesIn (ADR 1399)', () => {
  it('names an attempt of a brewer that proposes mutants', () => {
    assert.equal(takes(ref), true);
  });

  it('names no attempt of a brewer that proposes none', () => {
    assert.equal(takes({ ...ref, stepId: 'brew' }), false);
  });

  it('names no attempt of a batch the store does not hold', () => {
    assert.equal(takes({ ...ref, batchId: '99-1' }), false);
  });
});
