// The target issues the intake leaves alone for the batches of this Brewery (ADR 0466): the ones
// whose latest batch is not a cancelled one with its claim released.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold, type State } from '../../src/engine/fold.ts';
import { brewedIn } from '../../src/engine/intake.ts';
import type { Event } from '../../src/schemas/events.ts';

const routeBy = '2026-10-23T10:00:00.000Z';
const ordered = (batchId: string, issue: number, repo: string): Event => ({
  type: 'batch.ordered',
  batchId,
  order: { issue, repo },
  routeBy,
});
const cancelled = (batchId: string): Event => ({
  type: 'batch.cancelled',
  at: '2026-10-23T09:00:00.000Z',
  batchId,
  by: 'ann',
  via: 'terminal',
});
const applied = (batchId: string, ...effects: string[]): Event[] =>
  effects.map((effect) => ({
    type: 'effect.applied',
    key: effectKey.encode({ batchId, effect }),
    result: null,
  }));
const release = ['release.label', 'release.comment', 'release.intake', 'release.ref'];
const stateOf = (...events: Event[]): State => fold(events);

describe('brewedIn', () => {
  it('holds the issues with a batch in any lane that is not cancelled, of the repository only', () => {
    const state = stateOf(
      ordered('web-7', 7, 'acme/web'),
      ordered('web-8', 8, 'acme/web'),
      cancelled('web-8'),
      ordered('api-9', 9, 'acme/api'),
    );
    assert.deepStrictEqual([...brewedIn(state, 'Acme/Web')].sort(), [7, 8]);
    assert.deepStrictEqual([...brewedIn(state, 'acme/api')], [9]);
  });

  it('leaves out an issue whose latest batch was cancelled and whose release is done', () => {
    const state = stateOf(
      ordered('web-7', 7, 'acme/web'),
      cancelled('web-7'),
      ...applied('web-7', ...release),
    );
    assert.deepStrictEqual([...brewedIn(state, 'acme/web')], []);
  });

  it('holds an issue whose latest batch was cancelled until every effect of its release is applied', () => {
    for (const skipped of release) {
      const state = stateOf(
        ordered('web-7', 7, 'acme/web'),
        cancelled('web-7'),
        ...applied('web-7', ...release.filter((effect) => effect !== skipped)),
      );
      assert.deepStrictEqual([...brewedIn(state, 'acme/web')], [7], `without ${skipped}`);
    }
  });

  it('holds an issue whose latest batch is not cancelled, though an earlier one was', () => {
    const state = stateOf(
      ordered('web-7', 7, 'acme/web'),
      cancelled('web-7'),
      ...applied('web-7', ...release),
      ordered('web-7-2', 7, 'acme/web'),
    );
    assert.deepStrictEqual([...brewedIn(state, 'acme/web')], [7]);
  });
});
