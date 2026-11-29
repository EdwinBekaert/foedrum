// The recipe the red proof asks about a Gauger round the findings route sent back (ADR 0474): the
// one the round was scheduled under, which its batch may have left since.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sentBackByCellarman } from '../../src/checks/step-commits.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { attemptOf, orderedEvents } from '../helpers/rewind-events.ts';

describe('sentBackByCellarman asks for the recipe the round was scheduled under (ADR 0474)', () => {
  const [ordering] = orderedEvents;
  assert.ok(ordering !== undefined);
  const chosen = (recipe: string): Event => ({
    type: 'batch.recipe_chosen',
    batchId: '12-1',
    recipe,
    reason: 'label',
    source: 'label',
  });
  const nip = chosen('nip');
  const round = attemptOf('gauge', 2, { route: { from: 'implement', why: 'findings' } });
  /** The recipes the callback is asked about for the round, after the batch's order and `events`. */
  const asked = (events: readonly Event[]): string[] => {
    const batch = fold([ordering, ...events]).batches.get('12-1');
    assert.ok(batch !== undefined);
    const recipes: string[] = [];
    sentBackByCellarman(batch, 'gauge', 2, (_stepId, recipe) => {
      recipes.push(recipe);
      return true;
    });
    return recipes;
  };

  it("by the attempt's own, when the batch has left it since", () => {
    assert.deepEqual(asked([nip, ...round, chosen('deep-brew')]), ['nip']);
  });

  it("by the batch's, for an attempt that recorded none", () => {
    assert.deepEqual(asked([...round, nip]), ['nip']);
  });

  it('by an empty name when neither has one', () => {
    assert.deepEqual(asked(round), ['']);
  });
});
