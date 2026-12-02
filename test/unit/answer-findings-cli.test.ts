// `foedrum answer` on a findings stop whose words are not the form `fix 1,3 ignore 2` (ADR 0469),
// through runCli with an in-memory event store: refused with the line to type, appending nothing.

import assert from 'node:assert/strict';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CliContext, type CliResult, runCli } from '../../src/cli/run.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { linux } from '../helpers/doctor-facts.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { findingsStopEvents } from '../helpers/findings-stop.ts';

const cwd = join(sep, 'work', 'brewery');
const t0 = new Date('2026-10-15T12:00:00.000Z');
const recipes = fakeRecipes({
  stout: fakeRecipe({
    steps: ['implement', 'taste', 'tidy'],
    routes: { taste: { findings: 'implement' } },
    maxRounds: 1,
  }),
});

describe('foedrum answer: the words for the open findings (ADR 0469)', () => {
  let store: EventStore;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    store.withTransaction((tx) => {
      for (const event of findingsStopEvents({ batchId: '100-1' })) tx.append(event);
    });
  });
  afterEach(() => store.close());

  const run = (argv: string[]): Promise<CliResult> => {
    const context: CliContext = {
      cwd,
      gatherDoctorFacts: async () => linux(),
      // Closing is counted, not done, so the test can read the store afterwards.
      openStore: () => ({ ...store, close: () => {} }),
      openWritableStore: () => ({ ...store, close: () => {} }),
      recipes: () => recipes,
      brewers: () => ({ brewers: [], step: () => undefined }),
      lenses: () => ({ lenses: [], step: () => undefined }),
      user: () => 'ada',
      surface: 'terminal',
      now: () => t0,
      zone: () => 'Europe/Brussels',
      readKeptBranches: async () => assert.fail('no kept branch to read'),
      resolveRewindCommits: async () => assert.fail('no commit to resolve'),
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

  it('refuses numbers that are not a comma-separated list, with the line to type, appending nothing', async () => {
    const before = store.lastEventId();
    assert.deepStrictEqual(await run(['answer', '100', 'fix', '1;2']), {
      exitCode: 1,
      stdout: '',
      stderr:
        'foedrum answer: answer fix and ignore, each once, with finding numbers separated by commas: foedrum answer 100 fix <numbers> ignore <numbers>\n',
    });
    assert.equal(store.lastEventId(), before);
  });

  it('refuses a --note on an answer that is not for the open findings, appending nothing', async () => {
    // The same batch Stuck on a question instead: its answer reads no note.
    store.close();
    store = openSqliteEventStore(':memory:');
    const events = findingsStopEvents({ batchId: '100-1' });
    const stuck = events.at(-1);
    assert.ok(stuck?.type === 'batch.stuck');
    store.withTransaction((tx) => {
      for (const event of events.slice(0, -1)) tx.append(event);
      tx.append({
        ...stuck,
        reason: {
          kind: 'needs_input',
          stepId: 'taste',
          questions: [
            { q: 'Keep it?', options: ['yes', 'no'], recommended: 'yes', whyBlocking: 'x' },
          ],
        },
        options: ['answer', 'retry', 'cancel'],
      });
    });
    const before = store.lastEventId();
    assert.deepStrictEqual(await run(['answer', '100', 'yes', '--note', 'keep the old API']), {
      exitCode: 1,
      stdout: '',
      stderr:
        'foedrum answer: answer --note is for the fix round of a findings answer (ADR 0469)\n',
    });
    assert.equal(store.lastEventId(), before);
  });

  it('takes a --note with the open findings answered', async () => {
    const result = await run(['answer', '100', 'fix', '1', 'ignore', '2', '--note', 'poll first']);
    assert.equal(result.exitCode, 0, result.stderr);
  });

  it('refuses numbers without fix or ignore, with the line to type, appending nothing', async () => {
    const before = store.lastEventId();
    assert.deepStrictEqual(await run(['answer', '100', '1,3']), {
      exitCode: 1,
      stdout: '',
      stderr:
        'foedrum answer: answer fix and ignore, each once, with finding numbers separated by commas: foedrum answer 100 fix <numbers> ignore <numbers>\n',
    });
    assert.equal(store.lastEventId(), before);
  });

  it('refuses a word that is neither fix nor ignore with the line to type, appending nothing', async () => {
    const before = store.lastEventId();
    const result = await run(['answer', '100', 'retry']);
    assert.equal(result.exitCode, 1, result.stderr);
    assert.match(result.stderr, /foedrum answer 100 fix <numbers> ignore <numbers>/);
    assert.equal(store.lastEventId(), before);
  });
});
