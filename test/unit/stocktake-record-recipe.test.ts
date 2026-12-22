// The driver records a stocktake under the recipe of the attempt that takes it, so it reads the
// record back under that name too, whatever recipe the batch is on by then. Pure: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { recordedKey, recordedStocktake } from '../../src/engine/stocktake-record.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { BATCH, SECURITY, TIP } from '../helpers/security-stocktake.ts';

describe('recordedStocktake under a recipe the batch is not on', () => {
  const record = {
    repo: 'acme/web',
    commit: TIP,
    steps: [{ step: 'security', lens: 'diff/security' }],
    earlier: null,
  };
  const state = fold([
    eventBuilders['batch.ordered']({ batchId: BATCH, order: { issue: 12 } }),
    recipeChosenBy.label({ batchId: BATCH, recipe: 'stocktake', reason: 'label' }),
    eventBuilders['effect.applied']({
      key: effectKey.encode(recordedKey(BATCH, SECURITY)),
      result: record,
    }),
  ]);

  it('reads the record of the recipe it is asked for', () => {
    assert.deepEqual(recordedStocktake(state, BATCH, SECURITY), record);
  });

  it("reads that of the batch's own recipe when asked for none", () => {
    assert.equal(recordedStocktake(state, BATCH), undefined);
  });
});
