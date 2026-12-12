// What the driver asks about a prove attempt's brewer (ADR 1192g): the brewer of the attempt it
// proves, whose guards, retry mode and survey it keeps, never its own step's, which has none.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { attemptBrewers } from '../../src/cli/attempt-brewers.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, proofChosenEvent, recipeChosenBy } from '../helpers/events.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

// Step brew of recipe first is a Maltster-like brewer: reading, resuming, surveying, testMapOnly.
// Step crop of recipe learn is followed by a prove step, which has no brewer of its own.
const loaded = loadRecipes({
  recipes: [
    { path: 'recipes/first.jsonc', text: recipeText('first', [brewerStep('brew', 'maltster')]) },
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
      path: 'brewers/maltster.md',
      text: brewerText('maltster', {
        retryMode: 'resume',
        access: 'read',
        output: { doc: 'survey.md', schema: 'survey' },
        guards: ['testMapOnly'],
      }),
    },
    {
      path: 'brewers/cropper.md',
      text: brewerText('cropper', { output: { doc: 'crop.md', schema: 'learningList' } }),
    },
  ],
});
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));

const deadlineAt = '2026-10-17T13:00:00.000Z';
const proveRef = { batchId: 'b1', stepId: 'prove', attempt: 1 };

const events = (proves: boolean): Event[] => [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'first', reason: 'label' }),
  eventBuilders['step.scheduled']({ batchId: '12-1', stepId: 'brew', attempt: 1, deadlineAt }),
  eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'learn', reason: 'label' }),
  eventBuilders['step.scheduled']({ ...proveRef, deadlineAt }),
  ...(proves
    ? [
        proofChosenEvent({
          ...proveRef,
          source: { batch: '12-1', step: 'brew', attempt: 1 },
        }),
      ]
    : []),
];

const lookups = (proves: boolean) => {
  const state = fold(events(proves));
  return attemptBrewers({ state: () => state, brewers: loaded.brewers });
};

describe('attemptBrewers of a prove attempt (ADR 1192g)', () => {
  it("a prove attempt has the guards, the retry mode and the survey of the attempt it proves, not of its own step's", () => {
    const brewers = lookups(true);
    assert.equal(brewers.guarded(proveRef, 'testMapOnly'), true);
    assert.equal(brewers.guarded(proveRef, 'testsUnchanged'), false);
    assert.equal(brewers.resumes(proveRef), true);
    assert.equal(brewers.surveys(proveRef), true);
    assert.equal(brewers.reads(proveRef), true);
  });

  it('a prove step with no proof chosen has no brewer to answer: regression test', () => {
    const brewers = lookups(false);
    assert.equal(brewers.guarded(proveRef, 'testMapOnly'), false);
    assert.equal(brewers.resumes(proveRef), false);
    assert.equal(brewers.surveys(proveRef), false);
    assert.equal(brewers.reads(proveRef), false);
  });
});
