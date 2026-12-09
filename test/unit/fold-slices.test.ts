// A read and fold of the store in slices (foldStore): the state of `fold`, the maps copied once for
// the whole read, the position of a refused event in the whole log, and a turn of the event loop
// for each slice read.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { EventStore } from '../../src/engine/event-store.ts';
import { emptyState, fold, InvalidLogError } from '../../src/engine/fold.ts';
import { foldStore, SLICE } from '../../src/engine/fold-slices.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';

/** `count` batches ordered one after another. */
const ordered = (count: number): Event[] =>
  Array.from({ length: count }, (_, n) =>
    eventBuilders['batch.ordered']({ batchId: `${100 + n}-1`, order: { issue: 100 + n } }),
  );

/** A store of `events`, and the limit and the start of each read of it, in order. */
const storeOf = (events: readonly Event[]) => {
  const reads: { after: number; limit: number | undefined }[] = [];
  const inner = openSqliteEventStore(':memory:');
  inner.withTransaction((tx) => {
    for (const event of events) tx.append(event);
  });
  const store: EventStore = {
    ...inner,
    eventsAfter: (after, limit) => {
      reads.push({ after, limit });
      return inner.eventsAfter(after, limit);
    },
  };
  return { store, reads };
};

const none = { state: emptyState, lastId: 0 };

describe('foldStore', () => {
  it('ends with the state of a fold of the same events, over more than one slice', async () => {
    const events = ordered(SLICE * 2 + 1);
    const { store } = storeOf(events);
    const read = await foldStore(store, none);
    assert.equal(read.state.batches.size, SLICE * 2 + 1);
    assert.deepEqual(read.state, fold(events));
    assert.equal(read.events.length, SLICE * 2 + 1);
    assert.equal(read.lastId, SLICE * 2 + 1);
    store.close();
  });

  it('reads a slice at a time, and no more once a read comes back short', async () => {
    const { store, reads } = storeOf(ordered(SLICE + 5));
    await foldStore(store, none);
    assert.deepEqual(reads, [
      { after: 0, limit: SLICE },
      { after: SLICE, limit: SLICE },
    ]);
    store.close();
  });

  it('folds onto the state it is given, from the events after the last id', async () => {
    const all = ordered(SLICE + 5);
    const { store } = storeOf(all);
    const first = await foldStore(store, none);
    const { store: more } = storeOf(all);
    const rest = await foldStore(more, { state: fold(all.slice(0, 7)), lastId: 7 });
    assert.deepEqual(rest.state, first.state);
    assert.deepEqual(rest.events.length, SLICE + 5 - 7);
    assert.equal(rest.lastId, SLICE + 5);
    store.close();
    more.close();
  });

  it('keeps the last id it was given when there is nothing after it', async () => {
    const { store } = storeOf(ordered(3));
    const read = await foldStore(store, { state: emptyState, lastId: 3 });
    assert.deepEqual(read.events, []);
    assert.equal(read.lastId, 3);
    store.close();
  });

  it('gives the event loop back once for each slice', async () => {
    const { store } = storeOf(ordered(SLICE * 3));
    let turns = 0;
    let folding = true;
    const turn = (): void => {
      if (!folding) return;
      turns++;
      setImmediate(turn);
    };
    setImmediate(turn);
    await foldStore(store, none);
    folding = false;
    assert.ok(turns >= 3, `${turns} turns of the loop`);
    store.close();
  });

  it('gives it back for each slice of a store that answers with more than it was asked for', async () => {
    const events = ordered(SLICE * 3);
    const { store: inner } = storeOf(events);
    const store: EventStore = { ...inner, eventsAfter: (after) => inner.eventsAfter(after) };
    let turns = 0;
    let folding = true;
    const turn = (): void => {
      if (!folding) return;
      turns++;
      setImmediate(turn);
    };
    setImmediate(turn);
    const read = await foldStore(store, none);
    folding = false;
    assert.ok(turns >= 3, `${turns} turns of the loop`);
    assert.deepEqual(read.state, fold(events));
    inner.close();
  });

  it('copies the maps of the state as often as one fold of the same events does', async () => {
    const events = ordered(SLICE * 3 + 1);
    const { store } = storeOf(events);
    // `new Map(map)` takes the map's iterator once: the copies a fold makes are counted there.
    const iterator = Map.prototype[Symbol.iterator];
    let taken = 0;
    Map.prototype[Symbol.iterator] = function (this: Map<unknown, unknown>) {
      taken++;
      return iterator.call(this);
    };
    let whole: number;
    let sliced: number;
    try {
      fold(events);
      whole = taken;
      taken = 0;
      await foldStore(store, none);
      sliced = taken;
    } finally {
      Map.prototype[Symbol.iterator] = iterator;
    }
    assert.ok(whole > 0, 'a fold copies a map');
    assert.equal(sliced, whole);
    store.close();
  });

  it('names a refused event by its position in the whole log, not in its slice', async () => {
    const { store } = storeOf([
      ...ordered(SLICE + 5),
      eventBuilders['step.started']({ batchId: '100-1', stepId: 'plan' }),
    ]);
    await assert.rejects(foldStore(store, none), (error) => {
      assert.ok(error instanceof InvalidLogError);
      assert.equal(error.index, SLICE + 5);
      assert.match(error.message, new RegExp(`^Invalid event log at event ${SLICE + 5} `));
      return true;
    });
    store.close();
  });
});

describe('fold with a set of the maps it copied', () => {
  it('changes the state the last call returned in place when it is given the same set', () => {
    const owned = new WeakSet<ReadonlyMap<unknown, unknown>>();
    const [first, second] = ordered(2);
    assert.ok(first !== undefined && second !== undefined);
    const one = fold([first], emptyState, 0, owned);
    const two = fold([second], one, 1, owned);
    assert.equal(two.batches, one.batches);
    assert.equal(two.batches.size, 2);
  });

  it('leaves the state it was given as it was when the set is its own', () => {
    const [first, second] = ordered(2);
    assert.ok(first !== undefined && second !== undefined);
    const one = fold([first]);
    const two = fold([second], one, 1);
    assert.notEqual(two.batches, one.batches);
    assert.equal(one.batches.size, 1);
  });
});
