// The driver wiring files what a merged batch left in the leftovers issue of the target
// repository, as the Brewery's own identity. A fake GitHub and fake worktrees; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { done } from '../helpers/follow-on-endings.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

const pull = 'https://github.com/acme/web/pull/5';

describe('wireDriver with a merged batch whose brewer reported a capability missing', () => {
  const f = serveFixture();

  /**
   * A merged batch of Brewery issue 1 whose brewer reported a capability missing, applied once by
   * the wired driver, and the bodies of the comments it posted on that issue, first to last.
   */
  const applied = async () => {
    const recipes = fakeRecipes({
      lined: fakeRecipe({ steps: ['implement'], pullRequests: [pull] }),
    });
    const log = createCommandLog({ store: f.store, recipes });
    const accept = (command: Parameters<typeof log.issue>[0]): void => {
      assert.equal(log.issue(command, t0).kind, 'accepted');
    };
    accept({ kind: 'order', batchId: '1-1', order: { issue: 1 } });
    accept({ kind: 'route', batchId: '1-1', recipe: 'lined', reason: 'label', source: 'label' });
    const ref = { batchId: '1-1', stepId: 'implement', attempt: 1 };
    const worktree = {
      repo: 'acme/web',
      path: '/w/implement',
      branch: 'implement',
      commit: 'c'.repeat(40),
    };
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({ at: t0.toISOString(), ...ref, worktree }),
    });
    const missing = [{ capability: 'A store of orders', file: 'src/order.ts', line: 12 }];
    accept({ kind: 'finish', ...ref, ending: done(), missing });
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.ended']({
        batchId: '1-1',
        pullRequest: pull,
        state: 'merged',
      }),
    });
    const api = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/brewery': [{ number: 1, labels: [], author: 'ann', title: 'Order', body: 'Order.' }],
        'acme/web': [],
      },
      visibilities: { 'acme/web': 'public' },
    });
    const comments: string[] = [];
    const fetch: typeof api.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (init?.method === 'POST' && /\/repos\/acme\/brewery\/issues\/1\/comments$/i.test(url)) {
        comments.push((JSON.parse(String(init.body)) as { body: string }).body);
      }
      return api.fetch(input, init);
    };
    const wired = await wireDriver(
      f.setup,
      f.shell({ fetch }),
      { lock: f.lock },
      { takes: () => true, say: () => {}, report: () => {} },
    );
    await wired.driver.applyEffects();
    return { api, comments };
  };

  it('opens the leftovers issue on the target repository, not in the Brewery', async () => {
    const { api } = await applied();
    const opened = api.issues['acme/web'] ?? [];
    assert.equal(opened.length, 1);
    assert.deepStrictEqual(opened[0]?.labels, ['foedrum:leftovers']);
    assert.match(opened[0]?.body ?? '', /A store of orders/);
    assert.equal(api.issues['acme/brewery']?.length, 1, 'nothing new in the Brewery');
  });

  it('files the leftovers before the status comment, whose first write already links them', async () => {
    const { api, comments } = await applied();
    const [filed] = api.issues['acme/web'] ?? [];
    const status = comments.filter((body) => body.includes('batch `1-1`'));
    assert.ok(filed !== undefined && status.length > 0, `${status.length} status comments`);
    assert.match(status[0] ?? '', new RegExp(`acme/web#${filed.number}\\b.*\\b1 item\\b`));
  });
});
