// What `foedrum status` says of the schedules of foedrum.jsonc (#1893): one line for each, with its
// next time, above the batches. The lines come from the context's `schedules`, which reads the
// Brewery's issues; status shows what it gives, and never fails for it. Through runCli over an
// in-memory store.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CliResult, runCli } from '../../src/cli/run.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import { breweryConfig } from '../helpers/brewery-config.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipes } from '../helpers/fake-recipes.ts';

// The helper's clock: 2026-10-15T12:00:00Z.
const NOW = new Date('2026-10-15T12:00:00.000Z');
const REPITCH = 'schedule repitch every 28d: next 2026-11-12 12:00 UTC';
const STOCKTAKE =
  'schedule stocktake in acme/web every 7d on mon at 09:00: next 2026-10-19 07:00 UTC';

/** A foedrum.jsonc with room for every order, so no limit line comes above the board. */
const roomy = (): BreweryConfig =>
  ({
    ...BreweryConfig.parse(breweryConfig({ repositories: {} })),
    openOrders: 20,
  }) as BreweryConfig;

describe('foedrum status and the schedules of foedrum.jsonc (#1893)', () => {
  let store: EventStore;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
  });
  afterEach(() => store.close());

  const withBatch = (): void => {
    store.withTransaction((tx) => {
      tx.append(
        eventBuilders['batch.ordered']({
          batchId: '11-1',
          order: { issue: 11 },
          routeBy: '2026-12-31T00:00:00.000Z',
        }),
      );
    });
  };

  /** `foedrum status` with a serve seen five seconds ago, and `schedules` as the context gives them. */
  const status = async (
    schedules?: () => Promise<readonly string[]>,
  ): Promise<CliResult & { lines: string[] }> => {
    const context = storeCliContext(
      { ...store, serveSeen: () => new Date(NOW.getTime() - 5_000) },
      fakeRecipes({}),
      { config: roomy, ...(schedules === undefined ? {} : { schedules }) },
    );
    const result = await runCli(['status'], context);
    assert.equal(result.stderr, '');
    assert.equal(result.exitCode, 0);
    return { ...result, lines: result.stdout.split('\n') };
  };

  describe('with a batch', () => {
    beforeEach(withBatch);

    it('starts with the line of a schedule, then an empty line, then the batches', async () => {
      const { lines } = await status(async () => [REPITCH]);
      assert.equal(lines[0], REPITCH);
      assert.equal(lines[1], '');
      assert.equal(lines[2], '1 batch');
    });

    it('gives each schedule its own line, in the order given', async () => {
      const { lines } = await status(async () => [REPITCH, STOCKTAKE]);
      assert.deepEqual(lines.slice(0, 4), [REPITCH, STOCKTAKE, '', '1 batch']);
    });

    it('says nothing of schedules when there is none: regression test', async () => {
      const { lines } = await status(async () => []);
      assert.equal(lines[0], '1 batch');
    });

    it('says nothing of schedules when the context knows none: regression test', async () => {
      const { lines, stdout } = await status();
      assert.equal(lines[0], '1 batch');
      assert.equal(stdout.includes('schedule'), false, stdout);
    });

    it('lists the batches, and fails not, when the schedules cannot be read: regression test', async () => {
      const { lines } = await status(() => Promise.reject(new Error('GitHub answered 502')));
      assert.equal(lines[0], '1 batch');
    });
  });

  it('says them above an empty Brewery too', async () => {
    const { stdout } = await status(async () => [REPITCH]);
    assert.equal(stdout, `${REPITCH}\n\nNo batches.\n`);
  });
});
