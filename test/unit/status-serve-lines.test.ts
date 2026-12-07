// What `foedrum status` starts with when no serve drives the Brewery, or the checkout is behind
// origin/main (ADR 1376): through runCli over an in-memory store whose heartbeat the test sets, and
// a `behind` the test gives.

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
const BEHIND_41 =
  'this checkout is 41 commits behind origin/main: pull and restart serve to run them';
const NOT_RUNNING = 'serve is not running (last seen 2026-10-14 08:15 UTC)';

/** A foedrum.jsonc with room for every order, so no limit line comes above the board. */
const roomy = (): BreweryConfig =>
  ({
    ...BreweryConfig.parse(breweryConfig({ repositories: {} })),
    openOrders: 20,
  }) as BreweryConfig;

describe('foedrum status and the serve that drives the Brewery (#1376)', () => {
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

  /** `foedrum status`, with a serve last seen at `seen` (none when `undefined`), and `behind`. */
  const status = async (
    seen: Date | undefined,
    behind?: () => Promise<string | undefined>,
  ): Promise<CliResult & { lines: string[] }> => {
    const context = storeCliContext({ ...store, serveSeen: () => seen }, fakeRecipes({}), {
      config: roomy,
      ...(behind === undefined ? {} : { behind }),
    });
    const result = await runCli(['status'], context);
    assert.equal(result.stderr, '');
    assert.equal(result.exitCode, 0);
    return { ...result, lines: result.stdout.split('\n') };
  };

  describe('no serve drives the Brewery', () => {
    beforeEach(withBatch);

    it('starts with a line that says so and when a serve was last seen, to the minute in UTC', async () => {
      const { lines } = await status(new Date('2026-10-14T08:15:59.000Z'));
      assert.equal(lines[0], NOT_RUNNING);
      assert.equal(lines[1], '');
      assert.equal(lines[2], '1 batch');
    });

    it('starts with a line that says so, with no time, when no serve was ever seen', async () => {
      const { lines } = await status(undefined);
      assert.equal(lines[0], 'serve is not running');
      assert.equal(lines[2], '1 batch');
    });

    it('says so, and still lists every batch, when the heartbeat is an hour old', async () => {
      const { lines } = await status(new Date(NOW.getTime() - 60 * 60_000));
      assert.equal(lines[0], 'serve is not running (last seen 2026-10-15 11:00 UTC)');
      assert.ok(lines.includes('1 batch'), lines.join('\n'));
    });
  });

  it('says so above an empty Brewery too', async () => {
    const { stdout } = await status(new Date('2026-10-14T08:15:59.000Z'));
    assert.equal(stdout, `${NOT_RUNNING}\n\nNo batches.\n`);
  });

  describe('a serve drives the Brewery', () => {
    beforeEach(withBatch);

    it('says nothing of it for a serve seen five seconds ago in the status text', async () => {
      const { lines, stdout } = await status(new Date(NOW.getTime() - 5_000));
      assert.equal(lines[0], '1 batch');
      assert.equal(stdout.includes('serve is not running'), false, stdout);
    });
  });

  describe('the checkout is behind origin/main', () => {
    beforeEach(withBatch);
    const live = new Date(NOW.getTime() - 5_000);

    it("starts with the line `behind` gives, read from serve's last fetch", async () => {
      const { lines } = await status(live, async () => BEHIND_41);
      assert.equal(lines[0], BEHIND_41);
      assert.equal(lines[1], '');
      assert.equal(lines[2], '1 batch');
    });

    it('starts with the line of the missing serve, then the one of the checkout, above the batches', async () => {
      const { lines } = await status(new Date('2026-10-14T08:15:59.000Z'), async () => BEHIND_41);
      assert.equal(lines[0], NOT_RUNNING);
      const behind = lines.indexOf(BEHIND_41);
      assert.ok(behind > 0 && behind < lines.indexOf('1 batch'), lines.join('\n'));
    });

    it('lists the batches and says that no serve runs when the checkout cannot be read', async () => {
      const { lines } = await status(new Date('2026-10-14T08:15:59.000Z'), () =>
        Promise.reject(new Error('spawn git ENOENT')),
      );
      assert.equal(lines[0], NOT_RUNNING);
      assert.ok(lines.includes('1 batch'), lines.join('\n'));
    });

    it('says nothing when behind gives no line: regression test', async () => {
      const { lines } = await status(live, async () => undefined);
      assert.equal(lines[0], '1 batch');
    });

    it('says nothing of the checkout where no checkout is known: regression test', async () => {
      const { lines, stdout } = await status(live);
      assert.equal(lines[0], '1 batch');
      assert.equal(stdout.includes('behind'), false, stdout);
    });
  });
});
