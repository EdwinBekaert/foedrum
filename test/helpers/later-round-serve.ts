// What the tests of the later round serve starts by itself share: a pull request a guest tasting
// reviewed, a person's push to it, and a run of serve whose loop turn lasts five minutes of the
// clock, so that a quiet period of 15 minutes takes a few passes of the loop, not dozens. The
// boundary of the quiet period, 14 against 15 minutes, is pinned by intake-later-rounds.test.ts.

import type { FakeApiHeadChecks, FakeApiPull } from './fake-github-api.ts';
import { NEW_HEAD, posted, REVIEWED_HEAD } from './guest-rounds.ts';
import { dependabotServe, WEB } from './serve-dependabot.ts';
import { type ServeFixture, t0 } from './serve-fixture.ts';

export const MIN = 60_000;
/** One turn of serve's loop lasts five minutes of the clock. */
export const STEP = 5 * MIN;
export const START = t0.getTime();
/** Every check run and status on a head finished and passed. */
export const green: FakeApiHeadChecks = { runs: [{ name: 'ci' }, { name: 'lint' }] };

export const laterRoundServe = (f: ServeFixture) => {
  const d = dependabotServe(f);

  /** The earlier round of the pull request `number`: tasted at REVIEWED_HEAD, its brief posted. */
  const reviewed = (number = 7) =>
    posted({ batchId: `web-${number}`, head: REVIEWED_HEAD, issue: number });

  /**
   * A pull request of ann, who is in `users`, pushed to after the review: now at NEW_HEAD, ready for
   * review, with every check on that head passed, unless `more` says otherwise.
   */
  const pushed = (
    github: ReturnType<typeof d.fresh>,
    number = 7,
    more: Partial<FakeApiPull> = {},
  ) =>
    d.open(github, number, {
      author: 'ann',
      head: 'feature/greet',
      sha: NEW_HEAD,
      checks: { [NEW_HEAD]: green },
      ...more,
    });

  /** How many times serve listed the open pull requests of acme/web. */
  const listings = (github: ReturnType<typeof d.fresh>): number =>
    github.requests.filter((request) => request.startsWith(`GET /repos/${WEB}/pulls?`)).length;

  /**
   * Serves the pull request 7 with `release` withheld until twenty minutes have passed, five more
   * than the quiet period, so that only what `release` changes can have held the round back.
   * Returns whether the round started before `release`.
   */
  const heldUntil = async (github: ReturnType<typeof d.fresh>, release: () => void) => {
    let released = false;
    let startedBefore = true;
    await d.serve(github, {
      tickMs: STEP,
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

  return { d, reviewed, pushed, heldUntil, listings };
};
