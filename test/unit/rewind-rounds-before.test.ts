// The rounds a rewound Cellarman is given findings from, read straight from the folded batch (#1935).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { roundsBeforeRewind } from '../../src/brewers/attempt-rounds.ts';
import { fold } from '../../src/engine/fold.ts';
import { eventBuilders } from '../helpers/events.ts';

const BATCH = '12-1';

describe('roundsBeforeRewind (#1935)', () => {
  it('finds no round in a batch no attempt of which started: its path is empty', () => {
    const batch = fold([
      eventBuilders['batch.ordered']({
        batchId: BATCH,
        order: { issue: 12 },
        routeBy: '2026-10-25T13:00:00.000Z',
      }),
      eventBuilders['step.scheduled']({
        batchId: BATCH,
        stepId: 'taste',
        attempt: 1,
        deadlineAt: '2026-10-25T13:00:00.000Z',
      }),
    ]).batches.get(BATCH);
    assert.ok(batch !== undefined && batch.path === undefined);
    assert.equal(roundsBeforeRewind(batch, ['taste']), undefined);
  });
});
