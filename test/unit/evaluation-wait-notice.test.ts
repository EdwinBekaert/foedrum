// The driver's memory of a wait for an evaluation issue, through openDriver on an action whose
// only effect is the wait, and the line a command without serve's lead says of it.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatNotice } from '../../src/cli/serve.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { type DriverNotice, openDriver } from '../../src/engine/driver.ts';
import { AwaitsEvaluation, waitKey } from '../../src/engine/evaluate-effects.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';

const recipes = fakeRecipes({
  ale: fakeRecipe({
    steps: ['plan', 'open-pull-request'],
    actions: { 'open-pull-request': 'openPullRequest' },
    pullRequests: [],
  }),
});

describe('a wait for an evaluation issue', () => {
  it('is said once while its effect stays due, again for another one, and forgotten once it is applied', async () => {
    const store = openSqliteEventStore(':memory:');
    const clock = () => new Date('2026-12-19T12:00:00.000Z');
    const notices: DriverNotice[] = [];
    const wait = { revision: 'one', open: true };
    const driver = await openDriver({
      store,
      runner: fakeBrewerRunner({ plan: [behave.succeed()] }),
      recipes,
      clock,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      report: (notice) => notices.push(notice),
      actions: {
        due: (_state, { batchId }) => [waitKey(batchId, wait.revision)],
        target: {
          find: async () => undefined,
          apply: async () => {
            if (wait.open) throw new AwaitsEvaluation(30);
            return null;
          },
        },
        // No pull request here: the step ends once the wait is applied.
        ending: () => ({ kind: 'failed', retryable: false, reason: 'the wait is over' }),
      },
    });
    try {
      const log = createCommandLog({ store, recipes });
      log.issue({ kind: 'order', batchId: '12-1', order: { issue: 12 } }, clock());
      const route = { kind: 'route', batchId: '12-1', recipe: 'ale', reason: 'label' } as const;
      log.issue({ ...route, source: 'label' }, clock());
      const said = { kind: 'waiting_for_evaluation', batchId: '12-1', issue: 30 };

      await driver.tick();
      await driver.tick();
      assert.deepEqual(notices, [said]);
      assert.equal(driver.evaluationAwaited('12-1'), 30);

      wait.revision = 'two';
      await driver.tick();
      assert.deepEqual(notices, [said, said]);

      wait.open = false;
      await driver.tick();
      assert.equal(driver.evaluationAwaited('12-1'), undefined);
      assert.deepEqual(notices, [said, said]);
    } finally {
      driver.close();
      store.close();
    }
  });

  it('is one line that names the batch and the issue', () => {
    assert.equal(
      formatNotice({ kind: 'waiting_for_evaluation', batchId: '12-1', issue: 30 }),
      'batch 12-1 waits for its evaluation issue #30',
    );
  });
});
