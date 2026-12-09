// The state of a watch that started from a fold already made (boardState's `from`): the first board
// reads only what came after it, and a forget since still folds again from the first event.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { boardState } from '../../src/cli/status-watch-reads.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';

const batch = (issue: number): Event =>
  eventBuilders['batch.ordered']({ batchId: `${issue}-1`, order: { issue } });

describe('boardState from a fold already made', () => {
  let store: EventStore;
  /** The id each read of the events started after. */
  let reads: number[];

  beforeEach(() => {
    reads = [];
    const inner = openSqliteEventStore(':memory:');
    store = {
      ...inner,
      eventsAfter: (id, limit) => {
        reads.push(id);
        return inner.eventsAfter(id, limit);
      },
    };
    store.withTransaction((tx) => {
      for (const issue of [11, 12, 13]) tx.append(batch(issue));
    });
  });
  afterEach(() => store.close());

  const fromTwo = () => ({ state: fold([batch(11), batch(12)]), lastId: 2, count: 2 });

  it('reads only the events after the ones it was given, and ends with every batch', () => {
    const state = boardState(store, fromTwo());
    assert.deepEqual([...state().batches.keys()], ['11-1', '12-1', '13-1']);
    assert.deepEqual(reads, [2]);
  });

  it('folds again from the first event once a forget took events from it', () => {
    const state = boardState(store, fromTwo());
    store.forget(['11-1']);
    assert.deepEqual([...state().batches.keys()], ['12-1', '13-1']);
    assert.deepEqual(reads, [0]);
  });
});
