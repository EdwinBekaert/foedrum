// `foedrum serve` orders by itself a Dependabot bump GitHub proves: each intake pass
// lists the open pull requests of a repository with an intake, reads the bump facts of the ones
// Dependabot opened at a head no batch recorded, and orders the proven ones as `foedrum pr` does,
// at the head it read, to the brief that waits for a person. A repository may turn it off with
// `orderDependabot`. Serve's whole loop over an in-memory store, fake worktrees and a fake GitHub
// that lists, reads and labels pull requests; no process and no network.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PULL_REQUEST_RECIPE } from '../../src/engine/pull-request-claims.ts';
import { DEPENDABOT } from '../helpers/bump-facts.ts';
import { CLAIM_REF, dependabotServe, MOVED, WEB } from '../helpers/serve-dependabot.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';
import { ownCopy } from '../helpers/turned-off.ts';

describe('serve orders a proven Dependabot bump', () => {
  const f = serveFixture();
  const d = dependabotServe(f);

  it('orders it once, at the head GitHub gave it, routed to guest-tasting', async () => {
    const github = d.fresh();
    d.open(github, 7);
    await d.serve(github, { until: () => d.batchOf('web-7')?.recipe !== undefined });
    assert.deepStrictEqual(d.idsOf(7), ['web-7']);
    const batch = d.batchOf('web-7');
    assert.deepStrictEqual(batch?.claimedPullRequest, {
      head: d.headOfPull(github, 7),
      base: 'main',
      author: DEPENDABOT,
    });
    assert.equal(batch?.recipe?.name, PULL_REQUEST_RECIPE);
  });

  it('the intake routes a claimed pull request to pullRequestRecipe', async () => {
    const github = d.fresh();
    d.open(github, 7);
    await d.serve(github, {
      fields: { pullRequestRecipe: 'house-guest' },
      recipes: [ownCopy('recipes', 'guest-tasting', 'house-guest')],
      until: () => d.batchOf('web-7')?.recipe !== undefined,
    });
    assert.equal(d.batchOf('web-7')?.recipe?.name, 'house-guest');
  });

  it('orders it at the head its facts were read at when the head moved between the listing and that read', async () => {
    let moved = false;
    const github = d.fresh((method, url) => {
      // The first read of the pull request by number finds it after a push the listing did not see.
      if (!moved && method === 'GET' && /\/pulls\/7$/.test(url.pathname)) {
        moved = true;
        pull.sha = MOVED;
      }
      return undefined;
    });
    const pull = d.open(github, 7);
    await d.serve(github, { until: () => moved && d.batchOf('web-7') !== undefined });
    assert.deepStrictEqual(d.idsOf(7), ['web-7']);
    assert.equal(d.batchOf('web-7')?.claimedPullRequest?.head, MOVED);
  });

  it('orders a bump listed on a later page of a repository with more open pull requests than a page holds', async () => {
    const github = d.fresh();
    // 120 pull requests of people, which come first in the listing, and then the bump.
    for (let number = 10; number < 130; number++) d.open(github, number, { author: 'bob' });
    d.open(github, 200);
    await d.serve(github, { until: () => d.batchOf('web-200') !== undefined });
    assert.deepStrictEqual(d.idsOf(200), ['web-200']);
    assert.deepStrictEqual(d.idsOf(10), []);
  });

  it('orders each of two bumps and stops each at its brief, so that one waiting for a person holds up no other', {
    skip: d.sandboxed,
  }, async () => {
    const github = d.fresh();
    d.open(github, 7);
    d.open(github, 8);
    await d.serve(github, { until: () => d.atBrief('web-7') && d.atBrief('web-8') });
    assert.deepStrictEqual([...d.idsOf(7), ...d.idsOf(8)], ['web-7', 'web-8']);
    assert.deepStrictEqual([d.commentsOn(github, 7), d.commentsOn(github, 8)], [[], []]);
  });

  it('takes the claim foedrum pr takes: its ref and the foedrum:claimed label, and nothing else on the pull request', async () => {
    const github = d.fresh();
    const pull = d.open(github, 7);
    await d.serve(github, { until: () => pull.labels?.includes('foedrum:claimed') === true });
    assert.equal(github.refs.has(CLAIM_REF(7)), true);
    assert.deepStrictEqual(pull.labels, ['foedrum:claimed']);
    assert.deepStrictEqual(d.commentsOn(github, 7), []);
  });

  it('opens the Brewery issue that is its order, as the order of foedrum pr does', async () => {
    const github = d.fresh();
    d.open(github, 7);
    const opened = () =>
      (github.issues['acme/brewery'] ?? []).filter(({ title }) => title?.includes('acme/web#7'));
    await d.serve(github, { until: () => opened().length > 0 });
    assert.equal(opened().length, 1);
  });

  it('brews its checks, plans no Taster and stops at its brief, with nothing posted on the pull request', {
    skip: d.sandboxed,
  }, async () => {
    const github = d.fresh();
    d.open(github, 7);
    const { ran } = await d.serve(github, {
      until: d.settledAfter(github, () => d.atBrief('web-7')),
    });
    assert.ok(ran.length > 0, f.lines.join('\n'));
    assert.equal(d.batchOf('web-7')?.skipped?.has('taste'), true, f.lines.join('\n'));
    assert.equal(d.atBrief('web-7'), true);
    assert.deepStrictEqual(d.commentsOn(github, 7), []);
  });

  it('comments the brief once on the pull request when a person answers post', {
    skip: d.sandboxed,
  }, async () => {
    const github = d.fresh();
    d.open(github, 7);
    let answered = false;
    await d.serve(github, {
      each: () => {
        if (!answered && d.atBrief('web-7')) {
          answered = true;
          d.answer('web-7', 'post');
        }
      },
      until: d.settledAfter(github, () => d.commentsOn(github, 7).length > 0),
    });
    assert.equal(d.commentsOn(github, 7).length, 1);
    assert.match(d.commentsOn(github, 7)[0]?.body ?? '', /\*\*Read first:\*\* package\.json/);
  });

  it('lists the open pull requests once per pass, and asks again with the ETag it was given', async () => {
    const github = d.fresh();
    d.open(github, 7);
    await d.serve(github, {
      until: d.settledAfter(github, () => d.batchOf('web-7') !== undefined, 4),
    });
    const lists = github.requests.filter((request) =>
      request.startsWith(`GET /repos/${WEB}/pulls?`),
    );
    assert.ok(lists.length >= 3, lists.join('\n'));
    // At most one a pass, the pass in flight counted: never one a pull request.
    assert.ok(
      lists.length <= d.passes(github) + 1,
      `${lists.length} lists in ${d.passes(github)} passes`,
    );
    assert.equal(github.notModified.length, lists.length - 1, lists.join('\n'));
  });

  it('leaves the second of two bumps to a later pass while the open-order limit holds, and orders it once an order closes', {
    skip: d.sandboxed,
  }, async () => {
    const github = d.fresh();
    d.open(github, 7);
    d.open(github, 8);
    const both = ['web-7', 'web-8'];
    let first: string | undefined;
    let atBriefPass = 0;
    let cancelled = false;
    let heldMeanwhile: string[] = [];
    await d.serve(github, {
      intake: { openOrders: 1 },
      each: () => {
        if (first === undefined) {
          first = both.find(d.atBrief);
          if (first !== undefined) atBriefPass = d.passes(github);
        } else if (!cancelled && d.passes(github) >= atBriefPass + 3) {
          heldMeanwhile = both.filter((id) => d.batchOf(id) !== undefined);
          cancelled = true;
          d.cancel(first);
        }
      },
      until: () => both.every((id) => d.batchOf(id) !== undefined),
    });
    assert.deepStrictEqual(heldMeanwhile, [first]);
    assert.deepStrictEqual([...d.idsOf(7), ...d.idsOf(8)].sort(), both);
  });
});

describe('serve and orderDependabot', () => {
  const f = serveFixture();
  const d = dependabotServe(f);

  it('orders no bump of its repository by itself while the entry says orderDependabot: false', async () => {
    const github = d.fresh();
    d.open(github, 7);
    await d.serve(github, { web: { orderDependabot: false }, until: d.morePasses(github, 4) });
    assert.ok(d.passes(github) >= 4, 'the intake went on listing the repository');
    assert.deepStrictEqual(d.idsOf(7), []);
    assert.equal(github.refs.has(CLAIM_REF(7)), false);
  });

  it('orders a proven bump when the entry says orderDependabot: true, as when it leaves it out', async () => {
    const github = d.fresh();
    d.open(github, 7);
    await d.serve(github, {
      web: { orderDependabot: true },
      until: () => d.batchOf('web-7') !== undefined,
    });
    assert.deepStrictEqual(d.idsOf(7), ['web-7']);
  });
});
