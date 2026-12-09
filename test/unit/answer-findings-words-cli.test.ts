// `foedrum answer <n> fix 1:call,3:context ignore 2`: the word a person gives each finding they
// mark fix, through runCli with an in-memory event store: recorded on the answer's event, or
// refused naming the three words, appending nothing.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CliResult, runCli } from '../../src/cli/run.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { findingsStopEvents } from '../helpers/findings-stop.ts';

const recipes = fakeRecipes({
  stout: fakeRecipe({
    steps: ['implement', 'taste', 'tidy'],
    routes: { taste: { findings: 'implement' } },
    maxRounds: 1,
  }),
});

describe('foedrum answer: the word of each fix (ADR 0837)', () => {
  let store: EventStore;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    store.withTransaction((tx) => {
      for (const event of findingsStopEvents({ batchId: '100-1' })) tx.append(event);
    });
  });
  afterEach(() => store.close());

  const run = (argv: string[]): Promise<CliResult> => runCli(argv, storeCliContext(store, recipes));

  /** The findings of the answer appended after `since`, and the steps it scheduled. */
  const answeredSince = (since: number) => {
    const events = store.eventsAfter(since).map(({ event }) => event);
    const resumed = events.find((event) => event.type === 'batch.resumed');
    assert.ok(resumed?.type === 'batch.resumed', JSON.stringify(events));
    return {
      findings: resumed.findings,
      scheduled: events.flatMap((event) =>
        event.type === 'step.scheduled' ? [{ stepId: event.stepId, route: event.route }] : [],
      ),
    };
  };

  it('records the word of each fix number on the answer, and sends the batch back along the findings route', async () => {
    const before = store.lastEventId();
    const result = await run(['answer', '100', 'fix', '1:call,2:context']);
    assert.equal(result.exitCode, 0, result.stderr);
    const { findings, scheduled } = answeredSince(before);
    assert.deepStrictEqual(findings, {
      fix: [1, 2],
      ignore: [],
      words: { call: [1], context: [2] },
    });
    assert.deepStrictEqual(scheduled, [
      { stepId: 'implement', route: { from: 'taste', why: 'findings' } },
    ]);
  });

  it('records the word of a fix beside the ignore list', async () => {
    const before = store.lastEventId();
    const result = await run(['answer', '100', 'fix', '1:engine', 'ignore', '2']);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepStrictEqual(answeredSince(before).findings, {
      fix: [1],
      ignore: [2],
      words: { engine: [1] },
    });
  });

  it('takes a fix number with no word beside one with a word, and records only the word given', async () => {
    const before = store.lastEventId();
    const result = await run(['answer', '100', 'fix', '1,2:call']);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepStrictEqual(answeredSince(before).findings, {
      fix: [1, 2],
      ignore: [],
      words: { call: [2] },
    });
  });

  it('takes a --note beside the words, as it does beside numbers', async () => {
    const before = store.lastEventId();
    const result = await run([
      'answer',
      '100',
      'fix',
      '1:context',
      'ignore',
      '2',
      '--note',
      'poll first',
    ]);
    assert.equal(result.exitCode, 0, result.stderr);
    const resumed = store
      .eventsAfter(before)
      .map(({ event }) => event)
      .find((event) => event.type === 'batch.resumed');
    assert.ok(resumed?.type === 'batch.resumed', JSON.stringify(resumed));
    assert.deepStrictEqual(resumed.findings, { fix: [1], ignore: [2], words: { context: [1] } });
    assert.equal(resumed.note, 'poll first');
  });

  it('records no words for numbers with none, as before: regression test', async () => {
    const before = store.lastEventId();
    const result = await run(['answer', '100', 'fix', '1', 'ignore', '2']);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepStrictEqual(answeredSince(before).findings, { fix: [1], ignore: [2] });
  });

  it('refuses a word that is not one of the three, naming them, appending nothing', async () => {
    const before = store.lastEventId();
    const result = await run(['answer', '100', 'fix', '1:luck', 'ignore', '2']);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^foedrum answer: .*context.*call.*engine/);
    assert.equal(store.lastEventId(), before);
  });

  it('refuses a word on a finding marked ignore, naming the three words, appending nothing', async () => {
    const before = store.lastEventId();
    const result = await run(['answer', '100', 'fix', '1', 'ignore', '2:call']);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /^foedrum answer: .*context.*call.*engine/);
    assert.equal(store.lastEventId(), before);
  });
});
