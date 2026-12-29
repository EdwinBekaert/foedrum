// The lane label asks the recipes of serve whether a review can start a fix round at all: where it
// cannot, a ready pull request keeps foedrum:awaiting-merge. A fake GitHub stands for the host; no
// process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { pullRequestKey, pushKey } from '../../src/engine/pull-request.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { done } from '../helpers/follow-on-endings.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

const head = 'c'.repeat(40);

describe('runServe with a recipe with no way back and a review that asks for a fix (#2263)', () => {
  const f = serveFixture();

  it('labels the ready pull request foedrum:awaiting-merge', async () => {
    const api = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/brewery': [{ number: 12, labels: [], author: 'ann', title: 'Order', body: 'Order.' }],
        'acme/web': [],
      },
      visibilities: { 'acme/web': 'public' },
    });
    await api.fetch('https://api.github.com/repos/acme/web/pulls', {
      method: 'POST',
      body: JSON.stringify({ title: 'Order', head: 'foedrum/12-1', base: 'main', draft: true }),
    });
    const [pull] = api.pulls;
    assert.ok(pull);
    pull.sha = head;
    // The host holds the check the log records, so serve's read of it changes nothing.
    pull.checks = { [head]: { runs: [{ name: 'ci' }] } };
    const review = { id: 81, by: 'ann', body: 'Name the flag.', comments: [] };
    // On the host too, so that serve's read of the reviews keeps the recorded one.
    pull.reviews = [{ ...review, state: 'CHANGES_REQUESTED' }];
    const url = `https://github.com/acme/web/pull/${pull.number}`;
    const recipes = fakeRecipes({
      bare: fakeRecipe({
        steps: ['implement', 'open'],
        actions: { open: 'openPullRequest' },
        pullRequests: [],
      }),
    });
    f.setup = { ...f.setup, recipes, barkeeperDecidesReady: false };
    // A store of its own: the fixture's batch is routed to a recipe these do not have.
    f.store = openSqliteEventStore(':memory:');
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
    const brew = (stepId: string, opened: () => void = () => {}): void => {
      const ref = { batchId: '12-1', stepId, attempt: 1 };
      accept({
        kind: 'record',
        event: eventBuilders['step.started']({ at: t0.toISOString(), ...ref }),
      });
      opened();
      accept({ kind: 'finish', ...ref, ending: done() });
    };
    accept({ kind: 'order', batchId: '12-1', order: { issue: 12 } });
    accept({ kind: 'route', batchId: '12-1', recipe: 'bare', reason: 'label', source: 'label' });
    brew('implement');
    brew('open', () => {
      record(pushKey('12-1', 1), { branch: 'foedrum/12-1', commit: head, from: 'start' });
      record(pullRequestKey('12-1'), url);
    });
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.checks_finished']({
        batchId: '12-1',
        pullRequest: url,
        head,
        checks: [{ name: 'ci', kind: 'check_run', conclusion: 'success' }],
      }),
    });
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.reviews_read']({
        batchId: '12-1',
        pullRequest: url,
        reviews: [review],
      }),
    });

    let now = t0.getTime();
    const shell = f.shell({
      fetch: api.fetch,
      clock: () => new Date(now),
      wait: async () => {
        now += 10_000;
        if (now - t0.getTime() >= 300_000) f.controller.abort();
      },
    });
    assert.equal(await runServe(f.setup, shell), 0, f.lines.join('\n'));
    assert.equal(api.pulls[0]?.draft, false, f.lines.join('\n'));
    assert.deepStrictEqual(
      api.issue('acme/brewery', 12)?.labels.filter((label) => label.startsWith('foedrum:')),
      ['foedrum:awaiting-merge'],
      f.lines.join('\n'),
    );
  });
});
