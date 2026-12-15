// `foedrum answer` at a stop on text Foedrum cleaned (ADR 1729): the one question is the cleaned
// text's, the words are continue and stop, and keep is refused with the two lines to type. Through
// runCli with an in-memory event store; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { cleanedReason } from '../helpers/order-cleaning.ts';
import { checkedAt, issuePart, minute } from '../helpers/order-secrets.ts';
import { stuckAtEvents } from '../helpers/stuck-events.ts';

const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['plan', 'implement'] }) });
const checked = [checkedAt(issuePart, minute(1))];

const storeOf = (events: Event[]): EventStore => {
  const store = openSqliteEventStore(':memory:');
  store.withTransaction((tx) => {
    for (const event of events) tx.append(event);
  });
  return store;
};
const run = (store: EventStore, argv: string[]) => runCli(argv, storeCliContext(store, recipes));
const held = () => storeOf(stuckAtEvents('pint', cleanedReason({ checked })));

describe('foedrum answer at a stop on cleaned text', () => {
  it('answers continue to the one question: the step is scheduled and what passed is recorded', async () => {
    const store = held();
    const before = store.lastEventId();
    const result = await run(store, ['answer', '100', 'continue']);
    assert.equal(result.exitCode, 0, result.stderr);
    const appended = store.eventsAfter(before).map(({ event }) => event.type);
    assert.deepStrictEqual(appended.slice(0, 2), ['batch.resumed', 'step.scheduled']);
    assert.ok(appended.includes('order.checked'), appended.join(', '));
    store.close();
  });

  it('answers stop to end the batch', async () => {
    const store = held();
    const before = store.lastEventId();
    const result = await run(store, ['answer', '100', 'stop']);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepStrictEqual(
      store.eventsAfter(before).map(({ event }) => event.type),
      ['batch.cancelled'],
    );
    store.close();
  });

  it('refuses keep with the two lines to type, and records nothing', async () => {
    const store = held();
    const before = store.lastEventId();
    const result = await run(store, ['answer', '100', 'keep']);
    assert.notEqual(result.exitCode, 0);
    assert.ok(
      result.stderr.includes('foedrum answer 100 continue or foedrum answer 100 stop'),
      result.stderr,
    );
    assert.equal(store.lastEventId(), before);
    store.close();
  });

  it('shows the two lines to type when the answer is missing', async () => {
    const store = held();
    const missing = await run(store, ['answer', '100']);
    assert.equal(
      missing.stderr,
      'foedrum answer: missing <answers>; type foedrum answer 100 continue or foedrum answer 100 stop\n',
    );
    store.close();
  });
});
