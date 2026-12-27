// The held tickets of `foedrum barkeeper --json` where foedrum.jsonc names no Brewery repository.
// Through runCli on a store in memory: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import { stopRecipes } from '../helpers/barkeeper-stops.ts';
import { breweryConfig } from '../helpers/brewery-config.ts';
import { storeCliContext } from '../helpers/cli-context.ts';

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
