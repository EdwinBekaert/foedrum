// A head that moved: when the batch serve ordered stops at head_moved
// and the new head is still a proven bump, serve cancels it, signed foedrum, and orders the new
// head as `<alias>-<n>-<k>`; when it is no proven bump the batch stays stuck for a person, as a
// batch a person ordered with `foedrum pr` does. A batch stopped at its brief is a person's to
// answer: a person's `stop` ends it, and the next pass orders the new head; a person's `post`
// makes the bump reviewed, so its new head is a later round that waits until the pull request is
// ready, green and quiet for 15 minutes (test/unit/serve-later-rounds.test.ts). Serve's whole loop
// over an in-memory store, fake worktrees and a fake GitHub; no process and no network.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { PULL_REQUEST_RECIPE } from '../../src/engine/pull-request-claims.ts';
import { DEPENDABOT } from '../helpers/bump-facts.ts';
import { claimOrigin } from '../helpers/pull-request-claim.ts';
import { dependabotServe, MOVED, WEB } from '../helpers/serve-dependabot.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

describe('serve and a Dependabot bump whose head moved', () => {
  const f = serveFixture();
  const d = dependabotServe(f);

  it('cancels the batch it ordered at head_moved, signed foedrum, and orders the new head, still a proven bump, as web-7-2', {
    skip: d.sandboxed,
  }, async () => {
    const github = d.fresh();
    const pull = d.open(github, 7);
    await d.serve(github, {
      // Once the batch is ordered, before its first attempt: Dependabot rebased.
      each: () => {
        if (d.batchOf('web-7') !== undefined) pull.sha = MOVED;
      },
      // The route of web-7-2 comes a tick after its order: web-7's Brewery issue was closed by the cancel.
      until: () => d.batchOf('web-7-2')?.recipe !== undefined,
    });
    assert.deepStrictEqual(d.idsOf(7), ['web-7', 'web-7-2']);
    assert.equal(d.batchOf('web-7')?.lane.kind, 'cancelled');
    assert.equal(d.cancelledBy('web-7'), 'foedrum');
    assert.deepStrictEqual(d.batchOf('web-7-2')?.claimedPullRequest, {
      head: MOVED,
      base: 'main',
      author: DEPENDABOT,
    });
    assert.equal(d.batchOf('web-7-2')?.recipe?.name, PULL_REQUEST_RECIPE);
    assert.ok(
      d
        .events()
        .some(
          (event) =>
            event.type === 'batch.stuck' &&
            event.batchId === 'web-7' &&
            event.reason.kind === 'head_moved',
        ),
      'web-7 stopped at head_moved before it was cancelled',
    );
  });

  it('leaves the batch it ordered stuck at head_moved, for a person, when the new head is no proven bump', {
    skip: d.sandboxed,
  }, async () => {
    const github = d.fresh();
    const pull = d.open(github, 7);
    await d.serve(github, {
      each: () => {
        if (d.batchOf('web-7') === undefined) return;
        pull.sha = MOVED;
        pull.commits = [d.commit('mallory')];
      },
      until: d.settledAfter(github, () => d.stuckAt('web-7', 'head_moved')),
    });
    assert.equal(d.stuckAt('web-7', 'head_moved'), true);
    assert.equal(d.cancelledBy('web-7'), undefined);
    assert.deepStrictEqual(d.idsOf(7), ['web-7']);
  });

  it('regression: leaves the batch a person ordered with foedrum pr stuck at head_moved, though the new head is a proven bump', async () => {
    const github = d.fresh();
    const pull = d.open(github, 9);
    const approved = d.headOfPull(github, 9);
    pull.sha = MOVED;
    await d.serve(github, {
      before: (store) => {
        const person = createCommandLog({ store, recipes: f.setup.recipes });
        const order = {
          kind: 'order_again',
          batchId: 'web-9',
          order: { issue: 9, repo: WEB },
          by: 'ann',
          via: 'terminal',
          claimedPullRequest: claimOrigin(approved),
        } as const;
        assert.equal(person.issue(order, t0).kind, 'accepted');
        const route = {
          kind: 'route',
          batchId: 'web-9',
          recipe: PULL_REQUEST_RECIPE,
          reason: 'label',
          source: 'label',
        } as const;
        assert.equal(person.issue(route, t0).kind, 'accepted');
      },
      until: d.settledAfter(github, () => d.stuckAt('web-9', 'head_moved')),
    });
    assert.equal(d.stuckAt('web-9', 'head_moved'), true);
    assert.equal(d.cancelledBy('web-9'), undefined);
    assert.deepStrictEqual(d.idsOf(9), ['web-9']);
  });

  for (const word of ['post', 'stop']) {
    it(`leaves the batch stopped at its brief to a person, and orders the new head once a person answered ${word}`, {
      skip: d.sandboxed,
    }, async () => {
      const github = d.fresh();
      const pull = d.open(github, 7);
      let movedAt: number | undefined;
      let movedAtMs = 0;
      let orderedAtMs: number | undefined;
      let answered = false;
      let heldIds: string[] = [];
      let heldAtBrief = false;
      await d.serve(github, {
        tickMs: 60_000,
        each: () => {
          if (movedAt === undefined && d.atBrief('web-7')) {
            pull.sha = MOVED;
            // Every check on the new head passed.
            pull.checks = { [MOVED]: { runs: [{ name: 'ci' }] } };
            movedAt = d.passes(github);
            movedAtMs = d.clock().getTime();
          } else if (movedAt !== undefined && !answered && d.passes(github) >= movedAt + 3) {
            heldIds = d.idsOf(7);
            heldAtBrief = d.atBrief('web-7');
            answered = true;
            d.answer('web-7', word);
          }
          if (orderedAtMs === undefined && d.batchOf('web-7-2') !== undefined) {
            orderedAtMs = d.clock().getTime();
          }
        },
        until: () => d.batchOf('web-7-2')?.claimedPullRequest !== undefined,
      });
      assert.deepStrictEqual(heldIds, ['web-7']);
      assert.equal(heldAtBrief, true);
      // A person's answer ended it, never serve's cancel.
      assert.equal(d.cancelledBy('web-7'), word === 'stop' ? 'ann' : undefined);
      assert.equal(d.batchOf('web-7-2')?.claimedPullRequest?.head, MOVED);
      if (word === 'post') {
        // Posted, the bump is reviewed: the new head is a later round, 15 minutes after the push.
        assert.ok(
          orderedAtMs !== undefined && orderedAtMs >= movedAtMs + 15 * 60_000,
          `moved at ${movedAtMs}, ordered at ${orderedAtMs}`,
        );
      }
    });
  }
});
