// The driver wiring holds no brief back for a review that starts no fix round: a recipe with no way
// back from its pull request is marked ready, and its status comment says so. A fake GitHub and
// fake worktrees; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { pullRequestKey, pushKey } from '../../src/engine/pull-request.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { done } from '../helpers/follow-on-endings.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

const head = 'c'.repeat(40);

describe('wireDriver with a reviewed pull request whose recipe has no way back (#2131)', () => {
  const f = serveFixture();

  it('briefs it, marks it ready for review and says so in the status comment', async () => {
    const api = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/brewery': [{ number: 1, labels: [], author: 'ann', title: 'Order', body: 'Order.' }],
        'acme/web': [],
      },
      visibilities: { 'acme/web': 'public' },
    });
    const asked = await api.fetch('https://api.github.com/repos/acme/web/pulls', {
      method: 'POST',
      body: JSON.stringify({ title: 'Order', head: 'foedrum/1-1', base: 'main', draft: true }),
    });
    assert.equal(asked.status, 201);
    const url = `https://github.com/acme/web/pull/${api.pulls[0]?.number}`;
    const recipes = fakeRecipes({
      bare: fakeRecipe({
        steps: ['implement', 'open'],
        actions: { open: 'openPullRequest' },
        pullRequests: [],
      }),
    });
    const log = createCommandLog({ store: f.store, recipes });
    const accept = (command: Parameters<typeof log.issue>[0]): void => {
      const decision = log.issue(command, t0);
      assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    };
    const record = (key: Parameters<typeof effectKey.encode>[0], result: unknown): void =>
      accept({
        kind: 'record',
        event: eventBuilders['effect.applied']({ key: effectKey.encode(key), result }),
      });
    const run = (stepId: string): void => {
      const ref = { batchId: '1-1', stepId, attempt: 1 };
      accept({
        kind: 'record',
        event: eventBuilders['step.started']({ at: t0.toISOString(), ...ref }),
      });
    };
    const finish = (stepId: string): void =>
      accept({ kind: 'finish', batchId: '1-1', stepId, attempt: 1, ending: done() });
    accept({ kind: 'order', batchId: '1-1', order: { issue: 1 } });
    accept({ kind: 'route', batchId: '1-1', recipe: 'bare', reason: 'label', source: 'label' });
    run('implement');
    finish('implement');
    run('open');
    record(pushKey('1-1', 1), { branch: 'foedrum/1-1', commit: head, from: 'start' });
    record(pullRequestKey('1-1'), url);
    finish('open');
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.checks_finished']({
        batchId: '1-1',
        pullRequest: url,
        head,
        checks: [{ name: 'ci', kind: 'check_run', conclusion: 'success' }],
      }),
    });
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.reviews_read']({
        batchId: '1-1',
        pullRequest: url,
        reviews: [{ id: 81, by: 'ann', body: 'Name the flag.', comments: [] }],
      }),
    });

    const wired = await wireDriver(
      { ...f.setup, recipes, barkeeperDecidesReady: false },
      f.shell({ fetch: api.fetch }),
      { lock: f.lock },
      { takes: () => true, say: () => {}, report: () => {} },
    );
    await wired.driver.applyEffects();
    await wired.driver.applyEffects();

    assert.equal(api.pulls[0]?.draft, false);
    const comments = api.comments.get('acme/brewery#1') ?? [];
    const status = comments.map(({ body }) => body).join('\n');
    assert.match(status, /is ready to merge on `cccccccc`/);
  });
});
