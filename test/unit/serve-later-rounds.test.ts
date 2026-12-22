// Serve starts the later round of a guest tasting by itself: a pull request whose earlier round a
// person answered post, at a head newer than the one reviewed, once it is ready for review, its
// checks on the new head all finished and passed, and the newest push has been quiet for the
// recipe's `laterRoundAfter` (15 minutes by default). The earlier rounds are seeded as the events
// they leave; each test then runs serve's whole loop over an in-memory store, fake worktrees and a
// fake GitHub, a turn of the loop lasting five minutes of the clock. No process and no network. This
// file holds the gates and the quiet period; serve-later-rounds-more.test.ts holds the rest.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PULL_REQUEST_RECIPE } from '../../src/engine/pull-request-claims.ts';
import { NEW_HEAD, THIRD_HEAD } from '../helpers/guest-rounds.ts';
import { green, laterRoundServe, MIN, START, STEP } from '../helpers/later-round-serve.ts';
import { CLAIM_REF } from '../helpers/serve-dependabot.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';

describe('serve starts the later round of a pull request a guest tasting reviewed', () => {
  const f = serveFixture();
  const { d, reviewed, pushed, heldUntil } = laterRoundServe(f);

  it('starts it on a pull request that is ready, green on its new head and quiet for 15 minutes: web-7-2 at the new head, routed to guest-tasting', async () => {
    const github = d.fresh();
    pushed(github);
    let orderedAt: number | undefined;
    await d.serve(github, {
      tickMs: STEP,
      before: (store) => d.seed(store, reviewed()),
      each: () => {
        if (orderedAt === undefined && d.batchOf('web-7-2') !== undefined) {
          orderedAt = d.clock().getTime();
        }
      },
      // The route lands on a pass after the one that orders the batch, once its issue is opened.
      until: () => orderedAt !== undefined && d.batchOf('web-7-2')?.recipe !== undefined,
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

  it('reads the checks first for a later round, and of the pull request only its own facts once they are green', async () => {
    const github = d.fresh();
    const pull = pushed(github, 7, {
      checks: { [NEW_HEAD]: { runs: [{ name: 'ci', conclusion: 'failure' }] } },
    });
    let whileRed: readonly string[] | undefined;
    await heldUntil(github, () => {
      whileRed = [...github.requests];
      pull.checks = { [NEW_HEAD]: green };
    });
    const checksRead = (request: string) => request.includes(`/commits/${NEW_HEAD}/check-runs`);
    const factsRead = (request: string) =>
      /^GET \/repos\/acme\/web\/pulls\/7(?![\d])/.test(request);
    assert.ok(whileRed?.some(checksRead), 'the checks were read while they were red');
    assert.deepStrictEqual(whileRed?.filter(factsRead), []);
    // What was read up to the claim of the new round: what the round itself reads is not held here.
    const claim = github.requests.findIndex(
      (request) => request.startsWith('POST ') && request.endsWith('/git/refs'),
    );
    assert.ok(claim >= 0, 'the round was claimed');
    const before = github.requests.slice(0, claim);
    const facts = before.filter(factsRead);
    assert.ok(facts.length > 0, 'the pull request was read');
    assert.deepStrictEqual(
      facts.filter((request) => /\/pulls\/7\/(commits|files)/.test(request)),
      [],
    );
    assert.ok(before.findIndex(checksRead) < before.findIndex(factsRead), before.join('\n'));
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
      tickMs: STEP,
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
      tickMs: STEP,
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
});
