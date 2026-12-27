// A review that asks for a fix holds no pull request back where the recipe has no way back to brew
// one: serve makes it ready and tells of it through the notify command. A fake GitHub and a fake
// runner stand for the host and the command; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { pullRequestKey, pushKey } from '../../src/engine/pull-request.ts';
import { draftHeld, stillDraft } from '../../src/engine/ready-for-review.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { done } from '../helpers/follow-on-endings.ts';
import { recordingRunner } from '../helpers/notify.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

const head = 'c'.repeat(40);

describe('runServe with a notify command and a recipe with no way back (#1062)', () => {
  const f = serveFixture();

  /**
   * The fake GitHub of a batch of such a recipe whose draft pull request passed its check and has a
   * recorded review that asks for a fix, and the recipes, the store and its log set up in `f`.
   */
  const askedForAFix = async () => {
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
    // On the host too, so that serve's read of the reviews keeps the recorded one.
    pull.reviews = [
      { id: 81, by: 'ann', state: 'CHANGES_REQUESTED', body: 'Name the flag.', comments: [] },
    ];
    const url = `https://github.com/acme/web/pull/${pull.number}`;
    const recipes = fakeRecipes({
      bare: fakeRecipe({
        steps: ['implement', 'open'],
        actions: { open: 'openPullRequest' },
        pullRequests: [],
      }),
    });
    const notify = { command: 'send' };
    f.setup = { ...f.setup, recipes, notify, barkeeperDecidesReady: false };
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
        reviews: [{ id: 81, by: 'ann', body: 'Name the flag.', comments: [] }],
      }),
    });
    return { api, log };
  };

  it('tells of a ready pull request although a review asks for a fix', async () => {
    const { api } = await askedForAFix();
    const { sent, exec } = recordingRunner();
    let now = t0.getTime();
    const shell = f.shell({
      fetch: api.fetch,
      notify: exec,
      clock: () => new Date(now),
      wait: async () => {
        now += 10_000;
        if (now - t0.getTime() >= 300_000) f.controller.abort();
      },
    });
    assert.equal(await runServe(f.setup, shell), 0, f.lines.join('\n'));
    assert.equal(api.pulls[0]?.draft, false, f.lines.join('\n'));
    assert.equal(sent.length, 1, f.lines.join('\n'));
    assert.match(sent[0] ?? '', /waits for you: merge a pull request/);
  });

  it("records a person's draft of the ready pull request as held although a review asks for a fix", async () => {
    const { api, log } = await askedForAFix();
    let now = t0.getTime();
    let turned = false;
    let held = false;
    const shell = f.shell({
      fetch: api.fetch,
      notify: recordingRunner().exec,
      clock: () => new Date(now),
      wait: async () => {
        now += 10_000;
        const [pull] = api.pulls;
        // Only once the ledger holds Foedrum's ready mark, so the draft is a person's.
        if (!turned && pull !== undefined && !stillDraft(log.state(), '12-1')) {
          pull.draft = true;
          turned = true;
        }
        held = draftHeld(log.state(), '12-1');
        if (held || now - t0.getTime() >= 300_000) f.controller.abort();
      },
    });
    assert.equal(await runServe(f.setup, shell), 0, f.lines.join('\n'));
    assert.equal(turned, true, f.lines.join('\n'));
    assert.equal(held, true, f.lines.join('\n'));
  });
});
