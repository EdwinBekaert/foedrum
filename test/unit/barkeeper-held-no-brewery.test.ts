// The edges of the held tickets of `foedrum barkeeper --json`: a foedrum.jsonc that names no Brewery
// repository, and a `Not ready:` line with no reason. On a store in memory: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import { fold } from '../../src/engine/fold.ts';
import { bodyOf, notReadyOf } from '../../src/engine/plan-issues.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import { PlannedSubOrder } from '../../src/schemas/plan.ts';
import { stopRecipes } from '../helpers/barkeeper-stops.ts';
import { breweryConfig } from '../helpers/brewery-config.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders } from '../helpers/events.ts';
import { plannedOrder } from '../helpers/stocktake-walk.ts';

describe('the Not ready line of a sub-issue', () => {
  it('gives no reason where the line holds none', () => {
    const ordered = eventBuilders['batch.ordered']({ batchId: '7-1', order: { issue: 7 } });
    const batch = fold([ordered]).batches.get('7-1');
    assert.ok(batch !== undefined);
    const given = plannedOrder('api', { ready: false, refinement: 'dropped below' });
    const { refinement: _, ...entry } = PlannedSubOrder.parse(given);

    const body = bodyOf(batch, 7, 'plan', entry, 0);

    assert.match(body, /^- Not ready: $/m);
    assert.equal(notReadyOf(body), undefined);
  });
});

describe('foedrum barkeeper --json without a brewery in foedrum.jsonc', () => {
  it('says the held tickets are unread, and why', async () => {
    const context = storeCliContext(openSqliteEventStore(':memory:'), stopRecipes, {
      config: () => BreweryConfig.parse(breweryConfig()),
    });

    const result = await runCli(['barkeeper', '--json'], context);

    assert.equal(result.exitCode, 0, result.stderr);
    const { heldUnread } = JSON.parse(result.stdout) as { heldUnread?: string };
    assert.match(String(heldUnread), /foedrum\.jsonc names no brewery/);
  });
});
