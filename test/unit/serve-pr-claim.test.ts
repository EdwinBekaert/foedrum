// `foedrum serve` holds the batch of a claimed pull request (`foedrum pr`) to the head a person
// approved: the head check reaches the driver through serve's wiring, reads the pull request on the
// fake GitHub, and starts no brewer for a head that moved. In-memory store, fake worktrees and a
// fake GitHub.

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { fakeGitHubApi, headOf } from '../helpers/fake-github-api.ts';
import { claimOrigin, MOVED_HEAD } from '../helpers/pull-request-claim.ts';
import { config, local, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

describe('serve and the head of a claimed pull request', () => {
  const f = serveFixture();
  const { shell } = f;
  let now: number;
  beforeEach(() => {
    now = t0.getTime();
  });

  /** The Brewery of serve's own tests with the repository acme/web, aliased as web. */
  const webSetup = () => {
    const result = serveSetup(
      serveInputs({
        files: {
          ...serveInputs().files,
          config: config({}, { alias: 'web', intake: { labels: ['foedrum'] } }),
          local: local({ workRoot: f.dir.path }),
        },
      }),
    );
    return result.kind === 'ready' ? result.setup : assert.fail();
  };
  /** A clock that moves five seconds at every wait; serve stops once `stop` holds, or at 200 waits. */
  const ticking = (stop: () => boolean) => ({
    clock: () => new Date(now),
    wait: async () => {
      f.calls.push('wait');
      now += 5000;
      await new Promise((resolve) => setTimeout(resolve, 1));
      if (stop() || f.calls.length > 200) f.controller.abort();
    },
  });
  const empty = (): EventStore => {
    const inner = openSqliteEventStore(':memory:');
    return {
      ...inner,
      close: () => {
        f.closed++;
      },
    };
  };
  const state = () => createCommandLog({ store: f.store, recipes: f.setup.recipes }).state();

  /**
   * Someone opens a pull request of acme/web on the fake GitHub, and a person claims it at `approved`:
   * its batch is ordered and routed to the one-step recipe. The number it got and the head the fake
   * gives it are returned.
   */
  const claimed = async (approved: (head: string) => string) => {
    f.store = empty();
    f.setup = webSetup();
    const github = fakeGitHubApi({
      login: 'ann',
      issues: { 'acme/brewery': [], 'acme/web': [] },
    });
    const opened = await github.fetch('https://api.github.com/repos/acme/web/pulls', {
      method: 'POST',
      body: JSON.stringify({ title: 'Greet', head: 'feature/greet', base: 'main', body: 'Greets' }),
    });
    assert.equal(opened.status, 201);
    const number = github.pulls.at(-1)?.number ?? assert.fail('no pull request was opened');
    // GitHub also lists a pull request as an issue of its own number, whose labels and events the
    // claim and the order check read.
    github.issues['acme/web']?.push({
      number,
      labels: [],
      author: 'bob',
      title: 'Greet',
      body: 'Greets',
    });
    const head = headOf(number);
    const batchId = `web-${number}`;
    const log = createCommandLog({ store: f.store, recipes: f.setup.recipes });
    const ordered = log.issue(
      {
        kind: 'order_again',
        batchId,
        order: { issue: number, repo: 'acme/web' },
        by: 'ann',
        via: 'terminal',
        claimedPullRequest: claimOrigin(approved(head)),
      },
      t0,
    );
    assert.equal(ordered.kind, 'accepted');
    const routed = log.issue(
      { kind: 'route', batchId, recipe: 'stout', reason: 'label', source: 'label' },
      t0,
    );
    assert.equal(routed.kind, 'accepted');
    return { github, number, head, batchId };
  };

  it('starts no brewer and sticks the batch on the head it now has when the head moved', async () => {
    const { github, number, head, batchId } = await claimed(() => MOVED_HEAD);
    const stuck = () => state().batches.get(batchId)?.lane.kind === 'stuck';
    assert.equal(await runServe(f.setup, shell({ fetch: github.fetch, ...ticking(stuck) })), 0);
    const lane = state().batches.get(batchId)?.lane;
    assert.ok(lane?.kind === 'stuck', f.lines.join('\n'));
    assert.equal(lane.reason.kind, 'head_moved');
    assert.deepStrictEqual(
      lane.reason.kind === 'head_moved' && [lane.reason.approved, lane.reason.now],
      [MOVED_HEAD, head],
    );
    assert.deepStrictEqual(f.plans, []);
    assert.ok(github.requests.includes(`GET /repos/acme/web/pulls/${number}`));
  });

  it('starts the brewer when the head is the one that was approved', async () => {
    const { github, batchId } = await claimed((head) => head);
    const brewed = () => f.plans.length > 0 || state().batches.get(batchId)?.lane.kind === 'stuck';
    assert.equal(await runServe(f.setup, shell({ fetch: github.fetch, ...ticking(brewed) })), 0);
    assert.equal(f.plans.length, 1, f.lines.join('\n'));
    assert.notEqual(state().batches.get(batchId)?.lane.kind, 'stuck');
  });
});
