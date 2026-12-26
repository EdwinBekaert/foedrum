// The rest of serve's later round of a guest tasting, beside serve-later-rounds.test.ts, which
// holds the gates and the quiet period: the recipe's own `laterRoundAfter`, a pull request a
// Brewery batch opened, the listing's pages, an archived pull request, `orderDependabot: false`,
// the pull requests it never starts a round on, a reviewed Dependabot bump and a round whose head
// moved. The setting is the same: serve's whole
// loop over an in-memory store and a fake GitHub, a turn of the loop lasting five minutes. No
// process and no network.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEPENDABOT } from '../helpers/bump-facts.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import {
  answeredStop,
  NEW_HEAD,
  posted,
  REVIEWED_HEAD,
  THIRD_HEAD,
} from '../helpers/guest-rounds.ts';
import { green, laterRoundServe, MIN, START, STEP } from '../helpers/later-round-serve.ts';
import { CLAIM_REF, MOVED } from '../helpers/serve-dependabot.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';
import { ownCopy } from '../helpers/turned-off.ts';

describe('serve starts the later round of a pull request a guest tasting reviewed, and when not', () => {
  const f = serveFixture();
  const { d, reviewed, pushed, listings } = laterRoundServe(f);

  it('waits as long as the laterRoundAfter of the recipe pullRequestRecipe names', async () => {
    const github = d.fresh();
    pushed(github);
    const { path, text } = ownCopy('recipes', 'guest-tasting', 'house-guest');
    const slow = text.replace('"guest": true,', '"guest": true,\n  "laterRoundAfter": "30m",');
    let orderedAt: number | undefined;
    await d.serve(github, {
      tickMs: STEP,
      fields: { pullRequestRecipe: 'house-guest' },
      recipes: [{ path, text: slow }],
      before: (store) => d.seed(store, reviewed()),
      each: () => {
        if (orderedAt === undefined && d.batchOf('web-7-2') !== undefined) {
          orderedAt = d.clock().getTime();
        }
      },
      until: () => orderedAt !== undefined,
    });
    assert.ok(orderedAt !== undefined && orderedAt >= START + 30 * MIN, `ordered at ${orderedAt}`);
  });

  it("waits as long as the guest-tasting recipe's laterRoundAfter says", async () => {
    const github = d.fresh();
    pushed(github);
    let orderedAt: number | undefined;
    await d.serve(github, {
      tickMs: STEP,
      laterRoundAfter: '30m',
      before: (store) => d.seed(store, reviewed()),
      each: () => {
        if (orderedAt === undefined && d.batchOf('web-7-2') !== undefined) {
          orderedAt = d.clock().getTime();
        }
      },
      until: () => orderedAt !== undefined,
    });
    assert.ok(orderedAt !== undefined && orderedAt >= START + 30 * MIN, `ordered at ${orderedAt}`);
  });

  it("never starts one on a pull request a Brewery batch opened, though its head branch is the one a batch pushes: another reviewed pull request's round starts", async () => {
    const github = d.fresh();
    pushed(github, 7);
    pushed(github, 9, { head: 'foedrum/acme.brewery/web-4/acme.web' });
    await d.serve(github, {
      tickMs: STEP,
      before: (store) => d.seed(store, [...reviewed(7), ...reviewed(9)]),
      until: d.settledAfter(github, () => d.batchOf('web-7-2') !== undefined),
    });
    assert.deepStrictEqual(d.idsOf(7), ['web-7', 'web-7-2']);
    assert.deepStrictEqual(d.idsOf(9), ['web-9']);
    assert.equal(github.refs.has(CLAIM_REF(9)), false);
  });

  it("starts no round on a pull request a Brewery batch holds, though its head branch is an ordinary one: another reviewed pull request's round starts", async () => {
    const github = d.fresh();
    pushed(github, 7);
    pushed(github, 9);
    // Brewery issue 4's batch is on tap with pull request 9, which its branch does not say.
    const holding = [
      eventBuilders['batch.ordered']({ batchId: 'web-4', order: { issue: 4 } }),
      recipeChosenBy.label({ batchId: 'web-4', recipe: 'nip', reason: 'label' }),
      eventBuilders['batch.on_tap']({
        batchId: 'web-4',
        pullRequests: ['https://github.com/acme/web/pull/9'],
      }),
    ];
    await d.serve(github, {
      tickMs: STEP,
      before: (store) => d.seed(store, [...reviewed(7), ...reviewed(9), ...holding]),
      until: d.settledAfter(github, () => d.batchOf('web-7-2') !== undefined),
    });
    assert.deepStrictEqual(d.idsOf(7), ['web-7', 'web-7-2']);
    assert.equal(d.batchOf('web-9-2'), undefined);
    assert.equal(github.refs.has(CLAIM_REF(9)), false);
  });

  it('starts the round of a reviewed pull request listed past the first page, and reads the checks of no other pull request', async () => {
    const github = d.fresh();
    // 120 pull requests of people nobody reviewed come first in the listing, then the reviewed one.
    for (let number = 10; number < 130; number++) {
      d.open(github, number, { author: 'bob', head: `feature/${number}`, checks: {} });
    }
    pushed(github, 200);
    await d.serve(github, {
      tickMs: STEP,
      before: (store) => d.seed(store, reviewed(200)),
      until: () => d.batchOf('web-200-2') !== undefined,
    });
    assert.equal(d.batchOf('web-200-2')?.claimedPullRequest?.head, NEW_HEAD);
    const reads = github.requests.filter((request) => request.includes('/check-runs'));
    assert.ok(reads.length > 0, 'the checks of the reviewed pull request were read');
    assert.deepStrictEqual(
      reads.filter((request) => !request.includes(`/commits/${NEW_HEAD}/`)),
      [],
    );
    const readByNumber = github.requests.filter((request) => {
      const [, number] = /^GET \/repos\/acme\/web\/pulls\/(\d+)(?:\?|$)/.exec(request) ?? [];
      return number !== undefined && Number(number) < 130;
    });
    assert.deepStrictEqual(readByNumber, []);
  });

  it('starts no round on a reviewed pull request the archive holds a batch of, which the store forgot the heads of: the round of another reviewed pull request starts', async () => {
    const github = d.fresh();
    pushed(github, 7);
    pushed(github, 9);
    await d.serve(github, {
      tickMs: STEP,
      archived: ['2026-09-01/web-7'],
      // web-7 is archived; the store holds only its later batch, reviewed like web-9.
      before: (store) =>
        d.seed(store, [
          ...posted({ batchId: 'web-7-2', head: REVIEWED_HEAD, issue: 7 }),
          ...reviewed(9),
        ]),
      until: d.settledAfter(github, () => d.batchOf('web-9-2') !== undefined),
    });
    assert.deepStrictEqual(d.idsOf(9), ['web-9', 'web-9-2']);
    assert.deepStrictEqual(d.idsOf(7), ['web-7-2']);
    assert.equal(github.refs.has(CLAIM_REF(7)), false);
  });

  it('leaves the new head of a reviewed pull request nobody in users opened to a person: the round of another reviewed pull request starts', async () => {
    const github = d.fresh();
    pushed(github, 7, { author: 'bob' });
    pushed(github, 9);
    await d.serve(github, {
      tickMs: STEP,
      before: (store) => d.seed(store, [...reviewed(7), ...reviewed(9)]),
      until: d.settledAfter(github, () => d.batchOf('web-9-2') !== undefined),
    });
    assert.deepStrictEqual(d.idsOf(9), ['web-9', 'web-9-2']);
    assert.deepStrictEqual(d.idsOf(7), ['web-7']);
    assert.equal(github.refs.has(CLAIM_REF(7)), false);
  });

  it('starts no round in a repository whose entry says orderDependabot: false, though the pull request is ready, green and quiet', async () => {
    const github = d.fresh();
    pushed(github);
    await d.serve(github, {
      tickMs: STEP,
      web: { orderDependabot: false },
      before: (store) => d.seed(store, reviewed()),
      until: () => d.clock().getTime() >= START + 25 * MIN,
    });
    // The intake went on listing the repository for longer than the quiet period.
    assert.ok(d.passes(github) >= 5, `${d.passes(github)} passes`);
    assert.deepStrictEqual(d.idsOf(7), ['web-7']);
    assert.equal(github.refs.has(CLAIM_REF(7)), false);
  });

  it('regression: never orders the first guest tasting of a person’s pull request, though it is ready, green and quiet', async () => {
    const github = d.fresh();
    pushed(github, 8);
    await d.serve(github, {
      tickMs: STEP,
      until: () => d.clock().getTime() >= START + 25 * MIN,
    });
    // Serve listed the pull requests past the quiet period, so it reached pull request 8.
    assert.ok(listings(github) >= 5, `${listings(github)} listings`);
    assert.deepStrictEqual(d.idsOf(8), []);
    assert.equal(github.refs.has(CLAIM_REF(8)), false);
  });

  it('regression: starts no round on a pull request whose earlier round a person answered stop, though it is ready, green and quiet', async () => {
    const github = d.fresh();
    pushed(github);
    await d.serve(github, {
      tickMs: STEP,
      before: (store) =>
        d.seed(store, answeredStop({ batchId: 'web-7', head: REVIEWED_HEAD, issue: 7 })),
      until: () => d.clock().getTime() >= START + 25 * MIN,
    });
    // Serve listed the pull requests past the quiet period, so it reached pull request 7.
    assert.ok(listings(github) >= 5, `${listings(github)} listings`);
    assert.deepStrictEqual(d.idsOf(7), ['web-7']);
  });

  it('a push to a reviewed Dependabot pull request starts a later round 15 minutes on, not a cancel and a new order', {
    skip: d.sandboxed,
  }, async () => {
    const github = d.fresh();
    const pull = d.open(github, 7);
    let answered = false;
    let pushedAt: number | undefined;
    let orderedAt: number | undefined;
    await d.serve(github, {
      tickMs: STEP,
      each: () => {
        const now = d.clock().getTime();
        if (!answered && d.atBrief('web-7')) {
          answered = true;
          d.answer('web-7', 'post');
        } else if (answered && pushedAt === undefined && d.commentsOn(github, 7).length > 0) {
          // The brief is posted: the bump is reviewed. Dependabot rebases.
          pushedAt = now;
          pull.sha = MOVED;
          pull.checks = { [MOVED]: green };
        }
        if (orderedAt === undefined && d.batchOf('web-7-2') !== undefined) orderedAt = now;
      },
      until: () => orderedAt !== undefined,
    });
    assert.deepStrictEqual(d.idsOf(7), ['web-7', 'web-7-2']);
    assert.deepStrictEqual(d.batchOf('web-7-2')?.claimedPullRequest, {
      head: MOVED,
      base: 'main',
      author: DEPENDABOT,
    });
    assert.ok(
      pushedAt !== undefined && orderedAt !== undefined && orderedAt >= pushedAt + 15 * MIN,
      `pushed at ${pushedAt}, ordered at ${orderedAt}`,
    );
    assert.deepStrictEqual(
      d.events().filter((event) => event.type === 'batch.cancelled'),
      [],
    );
  });

  it('ends a later round whose head moved, signed foedrum, and starts the next round at the newest head once it is ready, green and quiet, leaving none stopped at head_moved', async () => {
    const github = d.fresh();
    const pull = pushed(github);
    let movedAt: number | undefined;
    let thirdAt: number | undefined;
    await d.serve(github, {
      tickMs: STEP,
      before: (store) => d.seed(store, reviewed()),
      each: () => {
        const now = d.clock().getTime();
        // Once web-7-2 is ordered, before its first attempt: its author pushes again.
        if (movedAt === undefined && d.batchOf('web-7-2') !== undefined) {
          movedAt = now;
          pull.sha = THIRD_HEAD;
          pull.checks = { [THIRD_HEAD]: green };
        }
        if (thirdAt === undefined && d.batchOf('web-7-3') !== undefined) thirdAt = now;
      },
      until: () => thirdAt !== undefined,
    });
    assert.deepStrictEqual(d.idsOf(7), ['web-7', 'web-7-2', 'web-7-3']);
    assert.equal(d.batchOf('web-7-2')?.lane.kind, 'cancelled');
    assert.equal(d.cancelledBy('web-7-2'), 'foedrum');
    assert.equal(d.batchOf('web-7-3')?.claimedPullRequest?.head, THIRD_HEAD);
    assert.ok(
      movedAt !== undefined && thirdAt !== undefined && thirdAt >= movedAt + 15 * MIN,
      `moved at ${movedAt}, next round ordered at ${thirdAt}`,
    );
    assert.equal(d.stuckAt('web-7-2', 'head_moved'), false);
  });
});
