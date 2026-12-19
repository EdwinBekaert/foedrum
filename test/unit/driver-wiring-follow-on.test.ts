// The driver wiring opens a follow-on issue on the target repository of a merged batch (#840), as
// the Brewery's own identity. A fake GitHub and fake worktrees; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

const pull = 'https://github.com/acme/web/pull/5';

describe('wireDriver with a merged batch whose brewer reported a capability missing', () => {
  const f = serveFixture();

  it('opens the follow-on issue on the target repository, not in the Brewery', async () => {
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
    const ending: Ending = {
      kind: 'succeeded',
      output: { status: 'done', summary: 'Built it.', assumptions: [] },
    };
    const missing = [{ capability: 'A store of orders', file: 'src/order.ts', line: 12 }];
    accept({ kind: 'finish', ...ref, ending, missing });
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
    const wired = await wireDriver(
      f.setup,
      f.shell({ fetch: api.fetch }),
      { lock: f.lock },
      { takes: () => true, say: () => {}, report: () => {} },
    );
    await wired.driver.applyEffects();
    const opened = api.issues['acme/web'] ?? [];
    assert.equal(opened.length, 1);
    assert.match(opened[0]?.body ?? '', /A store of orders/);
    assert.equal(api.issues['acme/brewery']?.length, 1, 'nothing new in the Brewery');
  });
});
