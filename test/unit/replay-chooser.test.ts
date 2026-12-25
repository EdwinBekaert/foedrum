// `foedrum replay` names the Barkeeper on the line of a recipe it chose, as the other texts that
// name who decided do (src/engine/typed-by.ts).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatReplay } from '../../src/cli/replay.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event, Surface } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

/** The recipe line of `foedrum replay` of a batch whose recipe `ada` chose through `via`. */
const recipeLine = (via: Surface): string => {
  const events: Event[] = [
    eventBuilders['batch.ordered']({
      batchId: '1-1',
      order: { issue: 1 },
      routeBy: '2026-11-03T12:20:00.000Z',
    }),
    recipeChosenBy.human({ batchId: '1-1', recipe: 'nip', reason: 'small', by: 'ada', via }),
  ];
  const batch = fold(events).batches.get('1-1');
  assert.ok(batch);
  const replay = formatReplay(
    batch,
    events.map((event, at) => ({ id: at + 1, event })),
  );
  return replay.split('\n').find((line) => line.startsWith('  recipe ')) ?? '';
};

describe('foedrum replay, the chooser of a recipe', () => {
  it('names the Barkeeper for a recipe it chose on its own', () => {
    assert.equal(recipeLine('barkeeper'), '  recipe  nip, chosen by the Barkeeper: small');
  });

  it('names who the Barkeeper typed a recipe for through once', () => {
    assert.equal(recipeLine('once'), '  recipe  nip, chosen by ada, typed by the Barkeeper: small');
  });
});
