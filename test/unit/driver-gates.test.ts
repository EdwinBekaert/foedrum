// The gates before an attempt's start (docs/design/engine/drivers.md), where two of them meet on one
// attempt. An in-memory store, and fakes for the runner, the head read and the bump proof.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { type DriverNotice, openDriver } from '../../src/engine/driver.ts';
import { PULL_REQUEST_RECIPE } from '../../src/engine/pull-request-claims.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { APPROVED_HEAD, claimOrigin, MOVED_HEAD } from '../helpers/pull-request-claim.ts';

const t0 = new Date('2026-12-18T12:00:00.000Z');
const batchId = 'web-7';
// The Taster's step alone, so the head is read first at the attempt a proven bump skips.
const recipes = fakeRecipes({
  [PULL_REQUEST_RECIPE]: fakeRecipe({ steps: ['taste'], guest: true }),
});

describe('the gates before a start', () => {
  it('holds a proven bump whose head moved for a person, and neither reads its proof nor tries to skip it', async (t) => {
    const store = openSqliteEventStore(':memory:');
    const log = createCommandLog({ store, recipes });
    const order = {
      kind: 'order_again',
      batchId,
      order: { issue: 7, repo: 'acme/web' },
      by: 'ada',
      via: 'terminal',
      claimedPullRequest: claimOrigin(APPROVED_HEAD),
    } as const;
    assert.equal(log.issue(order, t0).kind, 'accepted');
    const route = {
      kind: 'route',
      batchId,
      recipe: PULL_REQUEST_RECIPE,
      reason: 'label',
      source: 'label',
    } as const;
    assert.equal(log.issue(route, t0).kind, 'accepted');
    const runner = fakeBrewerRunner({});
    let proofReads = 0;
    const notices: DriverNotice[] = [];
    const driver = await openDriver({
      store,
      runner,
      recipes,
      clock: () => t0,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      headCheck: async () => ({ approved: APPROVED_HEAD, now: MOVED_HEAD }),
      bumpCheck: async () => {
        proofReads += 1;
        return true;
      },
      report: (notice) => notices.push(notice),
    });
    t.after(() => {
      driver.close();
      store.close();
    });
    await driver.tick();
    const batch = driver.state().batches.get(batchId);
    assert.equal(batch?.lane.kind === 'stuck' && batch.lane.reason.kind, 'head_moved');
    assert.equal(batch?.skipped, undefined);
    assert.equal(batch?.steps.get('taste')?.attempts.get(1)?.phase, 'scheduled');
    assert.deepEqual(runner.started, []);
    // A stuck batch refuses the skip's records, so what a skip that was tried leaves behind is the
    // read of its proof and those refusals.
    assert.equal(proofReads, 0);
    assert.deepEqual(notices, []);
  });
});
