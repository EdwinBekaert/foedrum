// The driver wiring gives the sibling section the Brewery's repository (#316): the pull request of
// a split order's sub-order names the sub-order that has no pull request yet by its Brewery issue.
// A fake GitHub and fake worktrees; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { pullRequestKey, pullRequestText } from '../../src/engine/pull-request.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

describe('wireDriver with a split order whose second sub-order has no pull request yet', () => {
  const f = serveFixture();

  it('writes the waiting sub-order into the sibling section as an issue of the Brewery, not of its repository', async () => {
    const web = 'acme/web';
    const batchId = '2-1';
    const pull = `https://github.com/${web}/pull/5`;
    f.store.withTransaction((tx) => {
      tx.append(
        eventBuilders['batch.ordered']({
          batchId: '1-1',
          order: { issue: 1 },
          routeBy: t0.toISOString(),
        }),
      );
      tx.append(
        eventBuilders['order.decomposed']({
          batchId: '1-1',
          subOrders: [
            { issue: 2, repo: web },
            { issue: 3, repo: web },
          ],
          dependencies: [{ subOrder: 3, blockedBy: 2, kind: 'code' }],
        }),
      );
      tx.append(eventBuilders['batch.on_tap']({ batchId: '1-1', pullRequests: [] }));
      tx.append(
        eventBuilders['batch.ordered']({
          batchId,
          order: { issue: 2 },
          parentBatchId: '1-1',
          routeBy: t0.toISOString(),
        }),
      );
      tx.append(
        eventBuilders['effect.applied']({
          key: effectKey.encode(pullRequestKey(batchId)),
          result: pull,
        }),
      );
      tx.append(eventBuilders['batch.on_tap']({ batchId, pullRequests: [pull] }));
    });
    const api = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/brewery': [1, 2, 3].map((number) => ({
          number,
          labels: [],
          author: 'ann',
          title: 'Order',
          body: 'Order.',
        })),
      },
      visibilities: { 'acme/web': 'public' },
    });
    api.pulls.push({
      repo: web,
      number: 5,
      author: 'ann',
      head: 'foedrum/2-1/acme.web',
      base: 'main',
      title: 'Order',
      body: pullRequestText({
        title: 'Order',
        closes: { repo: 'acme/brewery', issue: 2 },
        reports: [{ stepId: 'build', summary: 'Built it.', assumptions: [] }],
        key: pullRequestKey(batchId),
      }).body,
    });
    const wired = await wireDriver(
      f.setup,
      f.shell({ fetch: api.fetch }),
      { lock: f.lock },
      { takes: () => true, say: () => {}, report: () => {} },
    );
    await wired.driver.applyEffects();
    const body = api.pulls[0]?.body ?? '';
    assert.match(body, /^## Pull requests of this order$/m);
    assert.match(
      body,
      /^2\. acme\/brewery#3: not opened yet, merge after this pull request merges\.$/im,
    );
    assert.doesNotMatch(body, /acme\/web: not opened yet/);
  });
});
