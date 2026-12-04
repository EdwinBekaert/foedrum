// `foedrum answer <n> fix all` asks for the findings about a Gauger test file among every open
// finding of the stop, by their numbers (ADR 0533, ADR 0506), through runCli with an in-memory
// event store and a fake of the reader of the Gauger's commits.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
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

describe('foedrum answer fix all: the numbers asked of the Gauger’s commits (ADR 0533)', () => {
  let store: EventStore;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    store.withTransaction((tx) => {
      for (const event of findingsStopEvents({ batchId: '100-1' })) tx.append(event);
    });
  });
  afterEach(() => store.close());

  const run = (argv: string[], asked: number[][], opened: number[] = []) =>
    runCli(
      argv,
      storeCliContext(store, recipes, {
        gaugerFixes: async (_state, _batchId, open, fix) => {
          opened.push(open.length);
          asked.push([...fix]);
          return [];
        },
      }),
    );

  it('asks for the numbers of both open findings, not the word all', async () => {
    const asked: number[][] = [];
    const { exitCode } = await run(['answer', '100', 'fix', 'all'], asked);
    assert.equal(exitCode, 0);
    assert.deepStrictEqual(asked, [[1, 2]]);
  });

  it('asks for the numbers it was given with fix 2 ignore 1', async () => {
    const asked: number[][] = [];
    const { exitCode } = await run(['answer', '100', 'fix', '2', 'ignore', '1'], asked);
    assert.equal(exitCode, 0);
    assert.deepStrictEqual(asked, [[2]]);
  });

  it('asks about no open finding at a stop that does not offer the answer', async () => {
    store.close();
    store = openSqliteEventStore(':memory:');
    store.withTransaction((tx) => {
      for (const event of findingsStopEvents({ batchId: '100-1' })) {
        tx.append(
          event.type === 'batch.stuck'
            ? { ...event, options: event.options.filter((option) => option !== 'answer') }
            : event,
        );
      }
    });
    const asked: number[][] = [];
    const opened: number[] = [];
    await run(['answer', '100', 'fix', '1'], asked, opened);
    assert.deepStrictEqual(opened, [0]);
    assert.deepStrictEqual(asked, [[1]]);
  });
});
