// The environment wireDriver gives a brewer's session (ADR 1788): the Brewery's folder, found from
// the store beside which `.foedrum` sits, and the owner of the attempt, over the setup's forced
// variables. A batch is driven through the factory, so the variables are the wiring's own. No
// process starts.

import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { describe, it } from 'node:test';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { BREWERY_DIR_VAR, TEST_RUN_OWNER_VAR } from '../../src/engine/test-run-slots.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';

describe('wireDriver: the environment of a brewer’s session', () => {
  const f = serveFixture();

  it('holds the Brewery’s folder, the owner of the attempt and the setup’s forced variables', async () => {
    const setup = {
      ...f.setup,
      brewerEnv: { base: { PATH: '/usr/bin' }, forced: { npm_config_ignore_scripts: 'true' } },
    };
    const store = openSqliteEventStore(':memory:');
    store.replay([
      eventBuilders['batch.ordered']({
        batchId: '12-1',
        order: { issue: 12 },
        routeBy: '2026-12-31T00:00:00.000Z',
      }),
      recipeChosenBy.label({ batchId: '12-1', recipe: 'stout', reason: 'label' }),
      eventBuilders['step.scheduled']({
        batchId: '12-1',
        stepId: 'brew',
        attempt: 1,
        deadlineAt: '2099-01-01T00:00:00.000Z',
      }),
    ]);
    const { driver } = await wireDriver(
      setup,
      f.shell({ openStore: () => store }),
      { lock: f.lock },
      { takes: () => true, say: () => {}, report: () => {} },
    );
    await driver.tick();
    for (let wait = 0; wait < 20 && f.plans.length === 0; wait++) {
      await new Promise(setImmediate);
    }
    const env = f.plans[0]?.env ?? assert.fail(`no plan was made: ${f.lines.join('\n')}`);
    assert.equal(env[BREWERY_DIR_VAR], dirname(dirname(setup.store)));
    assert.equal(env[TEST_RUN_OWNER_VAR], 'brew-12-1-1');
    assert.equal(env.npm_config_ignore_scripts, 'true');
  });
});
