// Which recipe a Gauger round the findings route sent back was scheduled under does not decide
// whether the red proof proves it by passing (ADR 0528): whichever step's findings sent
// it back, so a callback that names no step the Cellarman's changes nothing; a failed route's round,
// the guard's hand-over, counts only when the step it came from is the Cellarman's in the recipe the
// round was scheduled under.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sentBackByCellarman } from '../../src/checks/step-commits.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { recipeChosenBy } from '../helpers/events.ts';
import { attemptOf, orderedEvents } from '../helpers/rewind-events.ts';

const [ordering] = orderedEvents;
assert.ok(ordering !== undefined);
const nip = recipeChosenBy.label({ batchId: '12-1', recipe: 'nip', reason: 'label' });
const deepBrew = recipeChosenBy.label({ batchId: '12-1', recipe: 'deep-brew', reason: 'label' });

describe("sentBackByCellarman asks a failed route's step under the recipe the round was scheduled under (ADR 0528)", () => {
  const handedOver = attemptOf('gauge', 2, { route: { from: 'implement', why: 'failed' } });
  /** Whether round 2 counts as sent back, when only `implement` of the recipe `nip` is the Cellarman. */
  const sentBack = (events: readonly Event[]): boolean => {
    const batch = fold([ordering, ...events]).batches.get('12-1');
    assert.ok(batch !== undefined);
    return sentBackByCellarman(
      batch,
      'gauge',
      2,
      (stepId, recipe) => stepId === 'implement' && recipe === 'nip',
    );
  };

  it("when the batch has left the attempt's own recipe since", () => {
    assert.equal(sentBack([nip, ...handedOver, deepBrew]), true);
  });

  it('when the attempt recorded no recipe and the batch has one', () => {
    assert.equal(sentBack([...handedOver, nip]), true);
  });

  it("is false when the attempt's own recipe is not the one that names the Cellarman, though the batch has since moved to it: regression test", () => {
    assert.equal(sentBack([deepBrew, ...handedOver, nip]), false);
  });
});

describe('sentBackByCellarman is true for a findings round whatever recipe it was scheduled under (ADR 0528)', () => {
  const round = attemptOf('gauge', 2, { route: { from: 'taste-tests', why: 'findings' } });
  /** Whether round 2 of the Gauger counts as sent back, when no step of any recipe is the Cellarman's. */
  const sentBack = (events: readonly Event[]): boolean => {
    const batch = fold([ordering, ...events]).batches.get('12-1');
    assert.ok(batch !== undefined);
    return sentBackByCellarman(batch, 'gauge', 2, () => false);
  };

  it("when the batch has left the attempt's own recipe since", () => {
    assert.equal(sentBack([nip, ...round, deepBrew]), true);
  });

  it('when the attempt recorded no recipe and the batch has one', () => {
    assert.equal(sentBack([...round, nip]), true);
  });

  it('when neither the attempt nor the batch has a recipe', () => {
    assert.equal(sentBack(round), true);
  });
});
