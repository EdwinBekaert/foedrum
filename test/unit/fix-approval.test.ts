// `foedrum fix`: the answer to the brewer's commit, its push, and the limit a fix shares with the
// review sessions. Through runServe and runCli on a fake GitHub.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ServeShell } from '../../src/cli/serve.ts';
import type { AttemptEnd } from '../../src/engine/brewer-runner.ts';
import type { FixRequest, FixResult } from '../../src/engine/fix-session.ts';
import { pushedByBatch } from '../../src/engine/pull-request.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { FIX, fixBrewery, SECOND_FIX, WHAT } from '../helpers/fix-fixture.ts';
import { handHead, heldReviews, wayBackSetup, webSetup } from '../helpers/review-verdict.ts';

describe('a small fix of a pull request', () => {
  const fix = fixBrewery();
  const { w, shell, serve, ok, no, order, approve, refuse, show, ran, staysUnpushed } = fix;

  it('an approval of another commit is refused', async () => {
    await ran();

    no(await approve(SECOND_FIX), new RegExp(SECOND_FIX.slice(0, 7)));
    await serve();
    assert.deepEqual(fix.pushed, []);
  });

  it('a change approved and not yet pushed takes no second answer', async () => {
    await ran();
    ok(await approve());

    no(await refuse('too late'), /waits for an answer/);
    await serve();
    assert.deepEqual(fix.pushed, [FIX]);
  });

  it('a refused fix is tried once more with the reason, then ends with nothing on the branch', async () => {
    await ran();
    ok(await refuse('the flag is --as-json'));
    await serve();
    assert.equal(fix.asked.length, 2, w.f.lines.join('\n'));
    assert.equal(fix.asked[1]?.refusedWhy, 'the flag is --as-json');
    assert.equal(fix.asked[1]?.order, WHAT);

    ok(await refuse('still wrong'));
    await serve();
    assert.equal(fix.asked.length, 2);
    await staysUnpushed(SECOND_FIX);
    ok(await order());
  });

  it('gives the retry after a refusal, and the next fix, a try number of its own', async () => {
    await ran();
    ok(await refuse('the flag is --as-json'));
    await serve();
    ok(await refuse('still wrong'));
    await serve();
    ok(await order());
    await serve();

    assert.deepEqual(
      fix.asked.map(({ attempt }) => attempt),
      [1, 2, 3],
    );
  });

  it('a pull request sent back after a small fix pushes the next round on top of the fix', async () => {
    const next = '3d'.repeat(20);
    w.f.setup = wayBackSetup(w.f.dir.path);
    await ran();
    ok(await approve());
    await serve();
    assert.deepEqual(fix.pushed, [FIX]);
    w.pushByHand(FIX);

    ok(await w.cli(['send-back', w.target(), 'Name the flag.']));
    const rounds: string[] = [];
    // The fake gives a comment no node id, so hiding the outdated brief would fail every pass:
    // the comment reads as deleted instead.
    const fetch: typeof globalThis.fetch = async (input, init) =>
      (init?.method ?? 'GET') === 'GET' &&
      /\/repos\/acme\/web\/issues\/comments\/\d/.test(`${input}`)
        ? new Response('{"message":"Not Found"}', { status: 404 })
        : w.f.api.fetch(input, init);
    await w.serve({
      fetch,
      push: () =>
        fakeBranchPush({
          commit: async () => next,
          remoteTip: async () => rounds.at(-1) ?? FIX,
          push: async (commit) => {
            rounds.push(commit);
          },
        }),
    } as Partial<ServeShell>);

    assert.deepEqual(rounds, [next], w.f.lines.join('\n'));
  });

  it('an approved fix that holds a secret is not pushed', async () => {
    await ran();
    fix.findings = [{ commit: FIX, place: 'README.md', line: 1, kind: 'GitHub token' }];
    const head = w.head();
    ok(await approve());
    await serve();

    assert.deepEqual(fix.scanned.at(-1), [head, FIX]);
    assert.deepEqual(fix.pushed, []);
    assert.match(await show(), /secret|GitHub token/i);
  });

  it("an approved fix is pushed as the batch's own and ends the verdict given before", async () => {
    await w.serve();
    ok(await w.ready());
    await w.serve();
    assert.equal(w.draft(), false, w.f.lines.join('\n'));
    ok(await order());
    await serve();
    ok(await approve());
    await serve();

    assert.deepEqual(fix.pushed, [FIX]);
    assert.equal(pushedByBatch(fix.folded(), '12-1', FIX), true);
    w.pushByHand(FIX);
    await serve();
    assert.equal(w.draft(), true, w.f.lines.join('\n'));
    assert.equal(w.verdicts().length, 1);
    ok(await w.ready({ head: FIX, reviewed: 'the fix' }));
    await serve();
    assert.equal(w.draft(), false, w.f.lines.join('\n'));
  });

  it('a head that moved ends the fix unpushed', async () => {
    await ran();
    w.pushByHand();
    await serve();
    fix.tip = handHead;
    await approve();
    await serve();

    assert.deepEqual(fix.pushed, []);
    assert.match(await show(), /moved|another head/i);
  });

  it('a head that moved after the approval, which the log has not read, ends the fix', async () => {
    await ran();
    ok(await approve());
    fix.tip = handHead;
    await serve();

    assert.deepEqual(fix.pushed, []);
    assert.match(await show(), /moved|another head/i);
  });

  it('a push the remote rejects ends the fix unpushed, with what the remote said', async () => {
    await ran();
    fix.rejected = 'the branch is not a fast-forward';
    ok(await approve());
    await serve();

    assert.deepEqual(fix.pushed, []);
    assert.match(await show(), /not a fast-forward/);
    ok(await order());
  });

  it('a fix waits at the limit it shares with the review sessions', async () => {
    w.f.setup = webSetup(w.f.dir.path, { reviewConcurrency: 1 });
    const reviews = heldReviews();
    await w.serve();
    await w.review();
    let tick = 0;
    let atLimit: number | undefined;
    await w.serve(
      { ...shell(), reviewSession: reviews.reviewSession },
      {
        each: async () => {
          tick++;
          if (tick === 3) ok(await order());
          if (tick === 9) {
            atLimit = fix.asked.length;
            reviews.end(0);
          }
        },
      },
    );

    assert.equal(reviews.asked.length, 1);
    assert.equal(atLimit, 0, w.f.lines.join('\n'));
    assert.equal(fix.asked.length, 1, w.f.lines.join('\n'));
  });

  it('a review waits while a fix fills the limit they share', async () => {
    w.f.setup = webSetup(w.f.dir.path, { reviewConcurrency: 1 });
    const reviews = heldReviews();
    let endFix: (result: FixResult) => void = () => {};
    const held: FixRequest[] = [];
    await w.serve();
    ok(await order());
    let tick = 0;
    let whileFixing: number | undefined;
    await w.serve(
      {
        ...shell(),
        reviewSession: reviews.reviewSession,
        fixSession: (request) => {
          held.push(request);
          return new Promise((resolve) => {
            endFix = resolve;
          });
        },
      },
      {
        each: async () => {
          tick++;
          if (tick === 3) await w.review();
          if (tick === 9) {
            whileFixing = reviews.asked.length;
            endFix({ kind: 'unchanged' });
          }
        },
      },
    );

    assert.equal(held.length, 1, w.f.lines.join('\n'));
    assert.equal(whileFixing, 0, w.f.lines.join('\n'));
    assert.equal(reviews.asked.length, 1, w.f.lines.join('\n'));
  });

  it('a fix takes no brewing slot', async () => {
    await w.serve();
    w.order(13);
    // The brewer of 13-1 runs until serve stops, so the one brewing slot stays taken.
    const busy: ServeShell['runner'] = () => ({
      start: () => {
        let stop: () => void = () => {};
        const ended = new Promise<AttemptEnd>((resolve) => {
          stop = () =>
            resolve({ ending: { kind: 'failed', retryable: false, reason: 'serve stopped' } });
        });
        return { ended, stop: () => stop() };
      },
      progress: () => undefined,
    });
    ok(await order());
    let brewing: string | undefined;
    await w.serve(
      {
        ...shell(),
        runner: busy,
        fixSession: (request, signal) => {
          brewing = fix.folded().batches.get('13-1')?.lane.kind;
          return fix.fixSession(request, signal);
        },
      },
      {},
    );

    assert.equal(fix.asked.length, 1, w.f.lines.join('\n'));
    assert.equal(brewing, 'brewing', w.f.lines.join('\n'));
  });
});
