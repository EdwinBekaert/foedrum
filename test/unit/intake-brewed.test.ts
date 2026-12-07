// The target issues the intake leaves alone for the batches of this Brewery: the ones
// whose latest batch is not a cancelled one with its claim released.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold, type State } from '../../src/engine/fold.ts';
import { brewedIn } from '../../src/engine/intake.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';

const routeBy = '2026-10-23T10:00:00.000Z';
const cancelledAt = '2026-10-23T09:00:00.000Z';
const orderedWeb7 = eventBuilders['batch.ordered']({
  batchId: 'web-7',
  order: { issue: 7, repo: 'acme/web' },
  routeBy,
});
const cancelledWeb7 = eventBuilders['batch.cancelled']({
  at: cancelledAt,
  batchId: 'web-7',
  by: 'ann',
  via: 'terminal',
});
const applied = (batchId: string, ...effects: string[]): Event[] =>
  effects.map((effect) =>
    eventBuilders['effect.applied']({ key: effectKey.encode({ batchId, effect }), result: null }),
  );
const release = ['release.label', 'release.comment', 'release.intake', 'release.ref'];
const stateOf = (...events: Event[]): State => fold(events);

describe('brewedIn', () => {
  it('holds the issues with a batch in any lane that is not cancelled, of the repository only', () => {
    const state = stateOf(
      orderedWeb7,
      eventBuilders['batch.ordered']({
        batchId: 'web-8',
        order: { issue: 8, repo: 'acme/web' },
        routeBy,
      }),
      eventBuilders['batch.cancelled']({
        at: cancelledAt,
        batchId: 'web-8',
        by: 'ann',
        via: 'terminal',
      }),
      eventBuilders['batch.ordered']({
        batchId: 'api-9',
        order: { issue: 9, repo: 'acme/api' },
        routeBy,
      }),
    );
    assert.deepStrictEqual([...brewedIn(state, 'Acme/Web')].sort(), [7, 8]);
    assert.deepStrictEqual([...brewedIn(state, 'acme/api')], [9]);
  });

  it('leaves out an issue whose latest batch was cancelled and whose release is done', () => {
    const state = stateOf(orderedWeb7, cancelledWeb7, ...applied('web-7', ...release));
    assert.deepStrictEqual([...brewedIn(state, 'acme/web')], []);
  });

  it('holds an issue whose latest batch was cancelled until every effect of its release is applied', () => {
    for (const skipped of release) {
      const state = stateOf(
        orderedWeb7,
        cancelledWeb7,
        ...applied('web-7', ...release.filter((effect) => effect !== skipped)),
      );
      assert.deepStrictEqual([...brewedIn(state, 'acme/web')], [7], `without ${skipped}`);
    }
  });

  it('holds an issue whose latest batch is not cancelled, though an earlier one was', () => {
    const state = stateOf(
      orderedWeb7,
      cancelledWeb7,
      ...applied('web-7', ...release),
      eventBuilders['batch.ordered']({
        batchId: 'web-7-2',
        order: { issue: 7, repo: 'acme/web' },
        routeBy,
      }),
    );
    assert.deepStrictEqual([...brewedIn(state, 'acme/web')], [7]);
  });
});
