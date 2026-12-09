// A fold in slices (foldInSlices): the state of `fold`, the position of a refused event in the whole
// log, and a turn of the event loop for each slice.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold, InvalidLogError } from '../../src/engine/fold.ts';
import { foldInSlices, SLICE } from '../../src/engine/fold-slices.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';

/** `count` batches ordered one after another. */
const ordered = (count: number): Event[] =>
  Array.from({ length: count }, (_, n) =>
    eventBuilders['batch.ordered']({ batchId: `${100 + n}-1`, order: { issue: 100 + n } }),
  );

describe('foldInSlices', () => {
  it('ends with the state of a fold of the same events, over more than one slice', async () => {
    const events = ordered(SLICE * 2 + 1);
    const sliced = await foldInSlices(events);
    assert.equal(sliced.batches.size, SLICE * 2 + 1);
    assert.deepEqual(sliced, fold(events));
  });

  it('folds onto the state it is given', async () => {
    const first = ordered(SLICE + 1);
    const rest = ordered(SLICE + 5).slice(SLICE + 1);
    const sliced = await foldInSlices(rest, fold(first));
    assert.equal(sliced.batches.size, SLICE + 5);
    assert.deepEqual(sliced, fold([...first, ...rest]));
  });

  it('gives the event loop back once for each slice', async () => {
    let turns = 0;
    let folding = true;
    const turn = (): void => {
      if (!folding) return;
      turns++;
      setImmediate(turn);
    };
    setImmediate(turn);
    await foldInSlices(ordered(SLICE * 3));
    folding = false;
    assert.ok(turns >= 3, `${turns} turns of the loop`);
  });

  it('names a refused event by its position in the whole log, not in its slice', async () => {
    const events = [
      ...ordered(SLICE + 5),
      eventBuilders['step.started']({ batchId: '100-1', stepId: 'plan' }),
    ];
    await assert.rejects(foldInSlices(events), (error) => {
      assert.ok(error instanceof InvalidLogError);
      assert.equal(error.index, SLICE + 5);
      assert.match(error.message, new RegExp(`^Invalid event log at event ${SLICE + 5} `));
      return true;
    });
  });
});
