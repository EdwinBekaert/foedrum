// `foedrum answer <n> fix all` asks for the findings about a Gauger test file among every open
// finding of the stop, by their numbers (ADR 0533, ADR 0506), through runCli with an in-memory
// event store and a fake of the reader of the Gauger's commits.

import assert from 'node:assert/strict';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CliContext, runCli } from '../../src/cli/run.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { linux } from '../helpers/doctor-facts.ts';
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

  const run = (argv: string[], asked: number[][], opened: number[] = []) => {
    const context: CliContext = {
      cwd: join(sep, 'work', 'brewery'),
      gatherDoctorFacts: async () => linux(),
      openStore: () => ({ ...store, close: () => {} }),
      openWritableStore: () => ({ ...store, close: () => {} }),
      recipes: () => recipes,
      brewers: () => ({ brewers: [], step: () => undefined }),
      lenses: () => ({ lenses: [], step: () => undefined }),
      user: () => 'ada',
      surface: 'terminal',
      now: () => new Date('2026-10-15T12:00:00.000Z'),
      zone: () => 'Europe/Brussels',
      readKeptBranches: async () => assert.fail('no kept branch to read'),
      resolveRewindCommits: async () => assert.fail('no commit to resolve'),
      gaugerFixes: async (_state, _batchId, open, fix) => {
        opened.push(open.length);
        asked.push([...fix]);
        return [];
      },
      config: () => assert.fail('no foedrum.jsonc to read'),
      claims: () => assert.fail('no claim host to reach'),
      queue: () => assert.fail('no queue to read'),
      serve: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
      brew: async () => assert.fail('no brew here'),
      watch: async () => assert.fail('no watch here'),
      resume: async () => assert.fail('no session to resume'),
      applyEffects: async () => [],
      driverRuns: () => true,
      setupProblems: async () => [],
      init: async () => assert.fail('no init here'),
      version: () => assert.fail('no version here'),
      env: {},
    };
    return runCli(argv, context);
  };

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
