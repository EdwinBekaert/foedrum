// A second `foedrum wind-down` while the Brewery already winds down (ADR 0472): decide refuses it, the
// command says why and appends nothing, and the first wind-down stays in force.

import assert from 'node:assert/strict';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CliContext, type CliResult, runCli } from '../../src/cli/run.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { linux } from '../helpers/doctor-facts.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { windDownCommand } from '../helpers/wind-down.ts';

const cwd = join(sep, 'work', 'brewery');
const t0 = new Date('2026-10-15T12:00:00.000Z');
const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['plan', 'implement'], maxAttempts: 1 }) });

describe('foedrum wind-down twice (#1239)', () => {
  let store: EventStore;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
  });
  afterEach(() => store.close());

  const run = (argv: string[]): Promise<CliResult> =>
    runCli(argv, {
      cwd,
      gatherDoctorFacts: async () => linux(),
      openStore: () => assert.fail('no read-only store here'),
      openWritableStore: () => ({ ...store, close: () => {} }),
      recipes: () => recipes,
      brewers: () => assert.fail('no brewer files to read'),
      lenses: () => assert.fail('no lens files to read'),
      user: () => 'ada',
      surface: 'terminal',
      now: () => t0,
      zone: () => 'UTC',
      readKeptBranches: async () => assert.fail('no kept branch to read'),
      resolveRewindCommits: async () => assert.fail('no commit to resolve'),
      config: () => assert.fail('no foedrum.jsonc to read'),
      claims: () => assert.fail('no claim host to reach'),
      queue: () => assert.fail('no queue to read'),
      serve: async () => assert.fail('no serve here'),
      brew: async () => assert.fail('no brew here'),
      watch: async () => assert.fail('no watch here'),
      resume: async () => assert.fail('no session to resume'),
      applyEffects: async () => [],
      driverRuns: () => true,
      setupProblems: async () => [],
      init: async () => assert.fail('no init here'),
      version: () => assert.fail('no version here'),
      env: {},
    } satisfies CliContext);

  it('refuses a wind-down while one is in force, saying so, and appends nothing', async () => {
    const log = createCommandLog({ store, recipes });
    assert.equal(log.issue(windDownCommand(), t0).kind, 'accepted');
    const before = store.lastEventId();
    const result = await run(['wind-down']);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^foedrum wind-down: the Brewery is already winding down/);
    assert.equal(store.lastEventId(), before);
  });

  it('accepts the first wind-down of the same Brewery', async () => {
    const result = await run(['wind-down']);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout, /winding down/);
  });
});
