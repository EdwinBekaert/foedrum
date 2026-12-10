// The driver wiring gives a claimed split order's release the Brewery's repository visibilities
// (ADR 0300): its comment on the target issue names a pull request by its place only where the
// target issue's readers cannot read the repository. No process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { subOrderMerged } from '../helpers/sub-order-merged.ts';

const open = 'https://github.com/acme/web/pull/5';
const unread = 'https://github.com/acme/other/pull/6';

describe('wireDriver with a claimed split order whose sub-orders all merged', () => {
  const f = serveFixture();

  it('names a merged pull request of a repository it could not read by its place only, in the release comment on the target issue', async () => {
    const batchId = 'web-7';
    f.store.withTransaction((tx) => {
      tx.append(
        eventBuilders['batch.ordered']({
          batchId,
          order: { issue: 7, repo: 'acme/web' },
          routeBy: t0.toISOString(),
        }),
      );
      tx.append(
        eventBuilders['effect.applied']({
          key: effectKey.encode({ batchId, effect: 'order.issue' }),
          result: 40,
        }),
      );
      tx.append(
        eventBuilders['order.decomposed']({
          batchId,
          subOrders: [
            { issue: 41, repo: 'acme/web' },
            { issue: 42, repo: 'acme/other' },
          ],
        }),
      );
      tx.append(eventBuilders['batch.on_tap']({ batchId }));
      tx.append(subOrderMerged(41, open, batchId));
      tx.append(subOrderMerged(42, unread, batchId));
    });
    const api = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/web': [{ number: 7, labels: [], author: 'ann', title: 'Split', body: 'Split.' }],
        'acme/brewery': [12, 40, 41, 42].map((number) => ({
          number,
          labels: [],
          author: 'ann',
          title: 'Split',
          body: 'Split.',
        })),
      },
      visibilities: { 'acme/web': 'public' },
    });
    const wired = await wireDriver(
      f.setup,
      f.shell({ fetch: api.fetch }),
      { lock: f.lock },
      {
        takes: () => true,
        say: () => {},
        report: () => {},
      },
    );
    await wired.driver.applyEffects();
    const body = api.comments.get('acme/web#7')?.at(-1)?.body ?? '';
    assert.ok(body.includes(open), body);
    assert.ok(!body.includes(unread), body);
    assert.ok(body.includes('a pull request in a private repository'), body);
  });
});
