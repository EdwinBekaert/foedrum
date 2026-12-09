// A command log that folds the store before it is used (catchUp): the same state as reading it, the
// events read once, and a fold again from the first after a forget.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';

const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['plan'] }) });
const batch = (issue: number): Event =>
  eventBuilders['batch.ordered']({ batchId: `${issue}-1`, order: { issue } });

describe('createCommandLog catchUp', () => {
  let store: EventStore;
  /** The id each read of the events started after. */
  let reads: number[];

  beforeEach(() => {
    reads = [];
    const inner = openSqliteEventStore(':memory:');
    store = {
      ...inner,
      eventsAfter: (id) => {
        reads.push(id);
        return inner.eventsAfter(id);
      },
    };
    store.withTransaction((tx) => {
      for (const issue of [11, 12, 13]) tx.append(batch(issue));
    });
  });
  afterEach(() => store.close());

  const log = () => createCommandLog({ store, recipes });
  const append = (issue: number) => store.withTransaction((tx) => tx.append(batch(issue)));

  it('folds every committed event, so the state it is then read as is already there', async () => {
    const terminal = log();
    await terminal.catchUp();
    assert.deepEqual([...terminal.state().batches.keys()], ['11-1', '12-1', '13-1']);
    // The read of the state asked only for what came after the last event folded.
    assert.deepEqual(reads, [0, 3]);
  });

  it('folds only what was committed since the last time', async () => {
    const terminal = log();
    await terminal.catchUp();
    append(14);
    await terminal.catchUp();
    assert.deepEqual([...terminal.state().batches.keys()], ['11-1', '12-1', '13-1', '14-1']);
    assert.deepEqual(reads, [0, 3, 4]);
  });

  it('folds again from the first event after a forget', async () => {
    const terminal = log();
    await terminal.catchUp();
    store.forget(['11-1']);
    await terminal.catchUp();
    assert.deepEqual([...terminal.state().batches.keys()], ['12-1', '13-1']);
  });
});
