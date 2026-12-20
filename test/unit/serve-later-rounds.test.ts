// Serve starts the later round of a guest tasting by itself: a pull request whose earlier round a
// person answered post, at a head newer than the one reviewed, once it is ready for review, its
// checks on the new head all finished and passed, and the newest push has been quiet for the
// recipe's `laterRoundAfter` (15 minutes by default). The earlier rounds are seeded as the events
// they leave; each test then runs serve's whole loop over an in-memory store, fake worktrees and a
// fake GitHub, a turn of the loop lasting a minute of the clock. No process and no network.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PULL_REQUEST_RECIPE } from '../../src/engine/pull-request-claims.ts';
import { DEPENDABOT } from '../helpers/bump-facts.ts';
import type { FakeApiHeadChecks, FakeApiPull } from '../helpers/fake-github-api.ts';
import {
  answeredStop,
  NEW_HEAD,
  posted,
  REVIEWED_HEAD,
  THIRD_HEAD,
} from '../helpers/guest-rounds.ts';
import { CLAIM_REF, dependabotServe, MOVED } from '../helpers/serve-dependabot.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

const MIN = 60_000;
const START = t0.getTime();
/** Every check run and status on a head finished and passed. */
const green: FakeApiHeadChecks = { runs: [{ name: 'ci' }, { name: 'lint' }] };

describe('serve starts the later round of a pull request a guest tasting reviewed', () => {
  const f = serveFixture();
  const d = dependabotServe(f);

  /** The earlier round of the pull request `number`: tasted at REVIEWED_HEAD, its brief posted. */
  const reviewed = (number = 7) =>
    posted({ batchId: `web-${number}`, head: REVIEWED_HEAD, issue: number });

  /**
   * A person's pull request its author pushed to after the review: now at NEW_HEAD, ready for
   * review, with every check on that head passed, unless `more` says otherwise.
   */
  const pushed = (
    github: ReturnType<typeof d.fresh>,
    number = 7,
    more: Partial<FakeApiPull> = {},
  ) =>
    d.open(github, number, {
      author: 'bob',
      head: 'feature/greet',
      sha: NEW_HEAD,
      checks: { [NEW_HEAD]: green },
      ...more,
    });

  /**
   * Serves the pull request 7 with `release` withheld until twenty minutes have passed, five more
   * than the quiet period, so that only what `release` changes can have held the round back.
   * Returns whether the round started before `release`.
   */
  const heldUntil = async (github: ReturnType<typeof d.fresh>, release: () => void) => {
    let released = false;
    let startedBefore = true;
    await d.serve(github, {
      tickMs: MIN,
      before: (store) => d.seed(store, reviewed()),
      each: () => {
        if (released || d.clock().getTime() < START + 20 * MIN) return;
        startedBefore = d.batchOf('web-7-2') !== undefined;
        released = true;
        release();
      },
      until: () => released && d.batchOf('web-7-2') !== undefined,
    });
    return { startedBefore };
  };

  it('starts it on a pull request that is ready, green on its new head and quiet for 15 minutes: web-7-2 at the new head, routed to guest-tasting', async () => {
    const github = d.fresh();
    pushed(github);
    let orderedAt: number | undefined;
    await d.serve(github, {
      tickMs: MIN,
      before: (store) => d.seed(store, reviewed()),
      each: () => {
        if (orderedAt === undefined && d.batchOf('web-7-2') !== undefined) {
          orderedAt = d.clock().getTime();
        }
      },
      until: () => orderedAt !== undefined,
    });
    assert.deepStrictEqual(d.idsOf(7), ['web-7', 'web-7-2']);
    assert.deepStrictEqual(d.batchOf('web-7-2')?.claimedPullRequest, {
      head: NEW_HEAD,
      base: 'main',
      author: 'bob',
    });
    assert.equal(d.batchOf('web-7-2')?.recipe?.name, PULL_REQUEST_RECIPE);
    // The earlier round is left as it ended.
    assert.equal(d.batchOf('web-7')?.lane.kind, 'on_tap');
    assert.equal(d.cancelledBy('web-7'), undefined);
    assert.equal(github.refs.has(CLAIM_REF(7)), true);
  });

  it('starts nothing for a draft pull request, and starts the round once it is ready for review', async () => {
    const github = d.fresh();
    const pull = pushed(github, 7, { draft: true });
    const { startedBefore } = await heldUntil(github, () => {
      pull.draft = false;
    });
    assert.equal(startedBefore, false);
    assert.equal(d.batchOf('web-7-2')?.claimedPullRequest?.head, NEW_HEAD);
  });

  it('starts nothing while a check run on its new head failed, and starts the round once the checks pass', async () => {
    const github = d.fresh();
    const pull = pushed(github, 7, {
      checks: { [NEW_HEAD]: { runs: [{ name: 'ci', conclusion: 'failure' }, { name: 'lint' }] } },
    });
    const { startedBefore } = await heldUntil(github, () => {
      pull.checks = { [NEW_HEAD]: green };
    });
    assert.equal(startedBefore, false);
    assert.equal(d.batchOf('web-7-2')?.claimedPullRequest?.head, NEW_HEAD);
  });

  it('starts nothing while a check run on its new head has not finished, and starts the round once it has', async () => {
    const github = d.fresh();
    const pull = pushed(github, 7, {
      checks: { [NEW_HEAD]: { runs: [{ name: 'ci' }, { name: 'lint', status: 'in_progress' }] } },
    });
    const { startedBefore } = await heldUntil(github, () => {
      pull.checks = { [NEW_HEAD]: green };
    });
    assert.equal(startedBefore, false);
    assert.equal(d.batchOf('web-7-2')?.claimedPullRequest?.head, NEW_HEAD);
  });

  it('starts nothing while a commit status on its new head failed, and starts the round once it passes', async () => {
    const github = d.fresh();
    const pull = pushed(github, 7, {
      checks: {
        [NEW_HEAD]: { runs: [{ name: 'ci' }], statuses: [{ context: 'deploy', state: 'failure' }] },
      },
    });
    const { startedBefore } = await heldUntil(github, () => {
      pull.checks = {
        [NEW_HEAD]: { runs: [{ name: 'ci' }], statuses: [{ context: 'deploy', state: 'success' }] },
      };
    });
    assert.equal(startedBefore, false);
    assert.equal(d.batchOf('web-7-2')?.claimedPullRequest?.head, NEW_HEAD);
  });

  it('starts nothing for a pull request whose newest push is under 15 minutes old, and starts the round once it is 15 minutes old', async () => {
    const github = d.fresh();
    pushed(github);
    let orderedAt: number | undefined;
    await d.serve(github, {
      tickMs: MIN,
      before: (store) => d.seed(store, reviewed()),
      each: () => {
        if (orderedAt === undefined && d.batchOf('web-7-2') !== undefined) {
          orderedAt = d.clock().getTime();
        }
      },
      until: () => orderedAt !== undefined,
    });
    // Serve first read the head in the first pass, at START: no push time is earlier.
    assert.ok(orderedAt !== undefined && orderedAt >= START + 15 * MIN, `ordered at ${orderedAt}`);
  });

  it('starts the wait again when its author pushes once more: the round starts 15 minutes after the newest head', async () => {
    const github = d.fresh();
    const pull = pushed(github);
    let pushedAt: number | undefined;
    let orderedAt: number | undefined;
    await d.serve(github, {
      tickMs: MIN,
      before: (store) => d.seed(store, reviewed()),
      each: () => {
        const now = d.clock().getTime();
        if (pushedAt === undefined && now >= START + 10 * MIN) {
          pushedAt = now;
          pull.sha = THIRD_HEAD;
          pull.checks = { [THIRD_HEAD]: green };
        }
        if (orderedAt === undefined && d.batchOf('web-7-2') !== undefined) orderedAt = now;
      },
      until: () => orderedAt !== undefined,
    });
    assert.equal(d.batchOf('web-7-2')?.claimedPullRequest?.head, THIRD_HEAD);
    assert.ok(
      pushedAt !== undefined && orderedAt !== undefined && orderedAt >= pushedAt + 15 * MIN,
      `pushed at ${pushedAt}, ordered at ${orderedAt}`,
    );
  });

  it("waits as long as the guest-tasting recipe's laterRoundAfter says", async () => {
    const github = d.fresh();
    pushed(github);
    let orderedAt: number | undefined;
    await d.serve(github, {
      tickMs: MIN,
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
      tickMs: MIN,
      before: (store) => d.seed(store, [...reviewed(7), ...reviewed(9)]),
      until: d.settledAfter(github, () => d.batchOf('web-7-2') !== undefined),
    });
    assert.deepStrictEqual(d.idsOf(7), ['web-7', 'web-7-2']);
    assert.deepStrictEqual(d.idsOf(9), ['web-9']);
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
      tickMs: MIN,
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

  it('regression: never orders the first guest tasting of a person’s pull request, though it is ready, green and quiet', async () => {
    const github = d.fresh();
    pushed(github, 8);
    await d.serve(github, {
      tickMs: MIN,
      until: () => d.clock().getTime() >= START + 25 * MIN,
    });
    assert.deepStrictEqual(d.idsOf(8), []);
    assert.equal(github.refs.has(CLAIM_REF(8)), false);
  });

  it('regression: starts no round on a pull request whose earlier round a person answered stop, though it is ready, green and quiet', async () => {
    const github = d.fresh();
    pushed(github);
    await d.serve(github, {
      tickMs: MIN,
      before: (store) =>
        d.seed(store, answeredStop({ batchId: 'web-7', head: REVIEWED_HEAD, issue: 7 })),
      until: () => d.clock().getTime() >= START + 25 * MIN,
    });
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
      tickMs: MIN,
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
      tickMs: MIN,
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
