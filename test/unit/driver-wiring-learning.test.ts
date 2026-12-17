// The writeLearnings action as the driver wiring builds it (ADR 1190f): a repitch batch whose list
// was answered is driven through wireDriver, so the action's routing and the process runner its
// afterRules gets are the factory's own. No process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import type { LearningWorktree } from '../../src/engine/learning-pull-requests.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecOptions } from '../../src/platform/processes.ts';
import { answeredList, repitchOrdered } from '../helpers/answered-list.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { cite, proposalOf } from '../helpers/learning-store.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';

describe('wireDriver: the writeLearnings action', () => {
  const f = serveFixture();

  it("runs a repository's afterRules in the clone's worktree through the shell's setup runner, with the network", async () => {
    const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const writeStep =
      loaded.recipes.find('repitch')?.steps[3] ?? assert.fail('repitch has no 4th step');
    const [web] = f.setup.repositories;
    assert.ok(web !== undefined, 'the setup holds no repository');
    const afterRules = { command: 'npm run rules:write', timeout: '5m' };
    const setup = {
      ...f.setup,
      recipes: loaded.recipes,
      brewers: loaded.brewers,
      repositories: [{ ...web, afterRules }],
      brewerEnv: {
        base: {
          ANTHROPIC_BASE_URL: 'https://llm.invalid',
          CLAUDE_CONFIG_DIR: '/home/ann/.claude',
          KEPT_BY_CHECKS: 'kept',
        },
        forced: {},
      },
    };
    const store = openSqliteEventStore(':memory:');
    // The fixture's issue 12 is the one its fake GitHub holds open.
    const batchId = '12-1';
    store.replay([
      ...repitchOrdered(batchId, 12),
      ...answeredList(
        batchId,
        1,
        [proposalOf('web-rule', 'A rule for web', [cite('1-1')], { repo: 'acme/web' })],
        [1],
      ),
      // The cropper's attempt after the answer ends, and the write step is scheduled.
      eventBuilders['step.scheduled']({ batchId, stepId: 'crop', attempt: 2 }),
      eventBuilders['step.started']({ batchId, stepId: 'crop', attempt: 2 }),
      eventBuilders['step.finished']({
        batchId,
        stepId: 'crop',
        attempt: 2,
        outcome: {
          kind: 'succeeded',
          output: { status: 'done', summary: 'Written', assumptions: [] },
        },
      }),
      eventBuilders['step.scheduled']({
        batchId,
        stepId: writeStep,
        attempt: 1,
        deadlineAt: '2026-10-17T13:00:00.000Z',
      }),
    ]);

    const setupRuns: (ExecOptions & { command: string })[] = [];
    const checkRuns: string[] = [];
    const clone = () => {
      const worktree: LearningWorktree = {
        open: async () => '/learning-worktree',
        write: async () => {},
        read: async () => undefined,
        commit: async () => 'c'.repeat(40),
      };
      return { worktree, push: fakeBranchPush() };
    };
    const shell = f.shell({
      openStore: () => store,
      learning: {
        brewery: () => ({ ...clone(), base: 'main' }),
        repository: clone,
      },
      exec: async (command) => {
        checkRuns.push(command);
        throw new Error('afterRules ran without the network');
      },
      setup: async (command, _args, options) => {
        setupRuns.push({ ...options, command });
        return { exitCode: 0, stdout: '', stderr: '', output: '' };
      },
    });
    const { driver } = await wireDriver(
      setup,
      shell,
      { lock: f.lock },
      {
        takes: () => true,
        say: () => {},
        report: () => {},
      },
    );
    await driver.tick();
    await driver.applyEffects();

    assert.deepStrictEqual(checkRuns, []);
    const events = store.eventsAfter(0).map(({ event }) => event.type);
    assert.equal(setupRuns.length, 1, events.join(', '));
    assert.equal(setupRuns[0]?.cwd, '/learning-worktree');
    assert.match(setupRuns[0]?.command ?? '', /npm run rules:write/);
    // The checks' environment: the brewers' own, without claude's login.
    const env = setupRuns[0]?.env ?? assert.fail('afterRules ran with no environment');
    assert.equal(env.KEPT_BY_CHECKS, 'kept');
    assert.deepStrictEqual(
      Object.keys(env).filter((name) => /^ANTHROPIC_|^CLAUDE_CONFIG_DIR$/i.test(name)),
      [],
    );
  });
});
