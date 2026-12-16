// What a stocktake batch recorded is read only while the batch is of the stocktake recipe (#1888): a
// person who moves the batch to another recipe leaves the recorded commit and repository behind, so
// the attempts of the new recipe start where they would for any batch.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { ownRepoOf } from '../../src/engine/repository-of.ts';
import { recordedKey, recordedStocktake } from '../../src/engine/stocktake-record.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const batchId = '12-1';
const commit = 'a'.repeat(40);

const recorded = eventBuilders['effect.applied']({
  key: effectKey.encode(recordedKey(batchId)),
  result: { repo: 'acme/web', commit, lenses: ['diff/security'] },
});

const stateOf = (...later: Event[]) =>
  fold([
    eventBuilders['batch.ordered']({ batchId, order: { issue: 12 } }),
    recipeChosenBy.label({ batchId, recipe: 'stocktake', reason: 'label' }),
    recorded,
    ...later,
  ]);

describe('what a stocktake batch recorded, read by the recipe the batch is of (#1888)', () => {
  it('gives the commit and the repository while the batch is of the stocktake recipe', () => {
    const state = stateOf();
    assert.equal(recordedStocktake(state, batchId)?.commit, commit);
    assert.equal(ownRepoOf(state, batchId), 'acme/web');
  });

  it('gives none once a person moved the batch to another recipe', () => {
    const state = stateOf(recipeChosenBy.human({ batchId, recipe: 'pint' }));
    assert.equal(recordedStocktake(state, batchId), undefined);
    assert.equal(ownRepoOf(state, batchId), undefined);
  });
});
