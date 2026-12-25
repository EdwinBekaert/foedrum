// A CliContext for a test of a command through runCli with an in-memory event store: every
// collaborator a test does not use fails the test, and a test passes only what it cares about.

import assert from 'node:assert/strict';
import { join, sep } from 'node:path';
import type { CliContext } from '../../src/cli/run.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { linux } from './doctor-facts.ts';
import type { fakeRecipes } from './fake-recipes.ts';

export function storeCliContext(
  store: EventStore,
  recipes: ReturnType<typeof fakeRecipes>,
  overrides: Partial<CliContext> = {},
): CliContext {
  return {
    cwd: join(sep, 'work', 'brewery'),
    gatherDoctorFacts: async () => linux(),
    // Closing is counted, not done, so the test can read the store afterwards.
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
    firstParentLine: async () => assert.fail('no line to read'),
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
    ...overrides,
  };
}
