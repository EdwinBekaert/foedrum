// The line that nothing runs a batch until serve or brew, which only retry, skip, answer and recipe
// write: a command that leaves a batch to no driver, and a check of drivers that fails.

import assert from 'node:assert/strict';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CliContext, type CliResult, runCli } from '../../src/cli/run.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { linux } from '../helpers/doctor-facts.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';

const cwd = join(sep, 'work', 'brewery');
const t0 = new Date('2026-10-15T12:00:00.000Z');
const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['plan', 'implement'], maxAttempts: 1 }) });

describe('the line that nothing runs the batch', () => {
  let store: EventStore;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    const log = createCommandLog({ store, recipes });
    const issue = (command: Parameters<typeof log.issue>[0]) =>
      assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
    // 22-1 failed at plan and can be retried; 23-1 brews.
    for (const issueNumber of [22, 23]) {
      const batchId = `${issueNumber}-1`;
      issue({ kind: 'order', batchId, order: { issue: issueNumber } });
      issue({ kind: 'route', batchId, recipe: 'pint', reason: 'label', source: 'label' });
      issue({
        kind: 'record',
        event: eventBuilders['step.started']({
          at: '2026-10-15T12:00:00.000Z',
          batchId,
          stepId: 'plan',
          attempt: 1,
        }),
      });
    }
    issue({
      kind: 'finish',
      batchId: '22-1',
      stepId: 'plan',
      attempt: 1,
      ending: { kind: 'failed', retryable: true, reason: 'tests fail' },
    });
  });
  afterEach(() => store.close());

  const run = (argv: string[], overrides: Partial<CliContext>): Promise<CliResult> =>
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
      // No driver runs, so the idle line shows in the output of a test that forgot its own: a throw
      // here would be caught by the command, which leaves the line out.
      driverRuns: () => false,
      setupProblems: async () => [],
      init: async () => assert.fail('no init here'),
      version: () => assert.fail('no version here'),
      env: {},
      ...overrides,
    });

  it('is left out of a command that says nothing of drivers, though none runs', async () => {
    assert.deepStrictEqual(await run(['cancel', '23'], { driverRuns: () => false }), {
      exitCode: 0,
      stdout: '#23 cancelled: by ada via terminal\n',
      stderr: '',
    });
  });

  it('is left out of a retry whose check of drivers fails, which is recorded and says where the batch is', async () => {
    const failing = (): boolean => {
      throw Object.assign(new Error('not a directory'), { code: 'ENOTDIR' });
    };
    assert.deepStrictEqual(await run(['retry', '22'], { driverRuns: failing }), {
      exitCode: 0,
      stdout: '#22 brewing: plan #2 scheduled\n',
      stderr: '',
    });
    assert.equal(store.eventsAfter(0).at(-1)?.event.type, 'step.scheduled');
  });
});
