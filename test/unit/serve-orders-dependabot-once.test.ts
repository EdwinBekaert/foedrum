// Serve orders a head of a pull request once: a head any batch of that pull request
// recorded is never ordered again by serve, in whatever lane the batch is, and a claim another
// Brewery holds is left alone. A read of the bump facts that fails orders nothing, is reported once
// and is tried again by the next pass. Serve's whole loop over an in-memory store, fake worktrees
// and a fake GitHub; no process and no network.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CLAIM_REF, dependabotServe, WEB } from '../helpers/serve-dependabot.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

describe('serve orders a head of a pull request once', () => {
  const f = serveFixture();
  const d = dependabotServe(f);

  /** The claims ever made of the pull request 7: one, whatever the passes after it did. */
  const claimsOf7 = (github: ReturnType<typeof d.fresh>) =>
    github.created.filter((ref) => ref === CLAIM_REF(7));

  it('orders nothing again at the head a batch of it is stopped at', {
    skip: d.sandboxed,
  }, async () => {
    const github = d.fresh();
    d.open(github, 7);
    await d.serve(github, { until: d.settledAfter(github, () => d.atBrief('web-7')) });
    assert.deepStrictEqual(d.idsOf(7), ['web-7']);
    assert.deepStrictEqual(claimsOf7(github), [CLAIM_REF(7)]);
  });

  it('orders nothing again once its batch is on tap and its claim released', {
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
      until: d.settledAfter(
        github,
        () => d.batchOf('web-7')?.lane.kind === 'on_tap' && !github.refs.has(CLAIM_REF(7)),
      ),
    });
    assert.deepStrictEqual(d.idsOf(7), ['web-7']);
    assert.deepStrictEqual(claimsOf7(github), [CLAIM_REF(7)]);
  });

  it('orders nothing again once its batch was cancelled and its claim released', {
    skip: d.sandboxed,
  }, async () => {
    const github = d.fresh();
    d.open(github, 7);
    let cancelled = false;
    await d.serve(github, {
      each: () => {
        if (!cancelled && d.atBrief('web-7')) {
          cancelled = true;
          d.cancel('web-7');
        }
      },
      until: d.settledAfter(
        github,
        () => d.batchOf('web-7')?.lane.kind === 'cancelled' && !github.refs.has(CLAIM_REF(7)),
      ),
    });
    assert.deepStrictEqual(d.idsOf(7), ['web-7']);
    assert.deepStrictEqual(claimsOf7(github), [CLAIM_REF(7)]);
  });

  it('orders nothing again once its batch is archived, which the store holds no more', async () => {
    const github = d.fresh();
    d.open(github, 7);
    // A control in the same passes: the archive holds web-7 and nothing else.
    d.open(github, 8);
    await d.serve(github, {
      archived: ['2026-09-01/web-7'],
      until: d.settledAfter(github, () => d.batchOf('web-8') !== undefined),
    });
    assert.deepStrictEqual(d.idsOf(7), []);
    assert.equal(github.refs.has(CLAIM_REF(7)), false);
  });

  it('orders a pull request whose number is the start of an archived pull request number', async () => {
    const github = d.fresh();
    d.open(github, 7);
    // The archive holds web-70 and web-70-2, which are batches of the pull request 70, not of 7.
    await d.serve(github, {
      archived: ['2026-09-01/web-70', '2026-09-02/web-70-2'],
      until: d.settledAfter(github, () => d.batchOf('web-7') !== undefined),
    });
    assert.deepStrictEqual(d.idsOf(7), ['web-7']);
    assert.deepStrictEqual(claimsOf7(github), [CLAIM_REF(7)]);
  });

  it('leaves alone a pull request whose claim another Brewery holds, and orders the next', async () => {
    const github = d.fresh();
    d.open(github, 7);
    d.open(github, 8);
    const message = JSON.stringify({
      brewery: 'other/brewery',
      issue: 7,
      claimedAt: t0.toISOString(),
    });
    const made = await github.fetch(`https://api.github.com/repos/${WEB}/git/commits`, {
      method: 'POST',
      body: JSON.stringify({ message }),
    });
    const { sha } = (await made.json()) as { sha: string };
    const ref = await github.fetch(`https://api.github.com/repos/${WEB}/git/refs`, {
      method: 'POST',
      body: JSON.stringify({ ref: 'refs/foedrum/claims/issues/7', sha }),
    });
    assert.equal(ref.status, 201);
    await d.serve(github, {
      until: d.settledAfter(github, () => d.batchOf('web-8') !== undefined),
    });
    assert.deepStrictEqual(d.idsOf(7), []);
    assert.equal(github.refs.get(CLAIM_REF(7)), sha);
    assert.equal(github.pulls.find(({ number }) => number === 7)?.labels, undefined);
  });

  it('reports a read of its facts that fails once, orders nothing meanwhile, and orders it at the pass after the read works', async () => {
    let failing = true;
    const github = d.fresh((method, url) =>
      failing && method === 'GET' && /\/pulls\/7\/commits$/.test(url.pathname)
        ? { status: 502, body: { message: 'Bad Gateway' } }
        : undefined,
    );
    d.open(github, 7);
    let orderedWhileFailing = false;
    let failedAt: number | undefined;
    await d.serve(github, {
      each: () => {
        if (!failing) return;
        orderedWhileFailing ||= d.batchOf('web-7') !== undefined;
        if (github.requests.some((request) => /pulls\/7\/commits/.test(request))) {
          failedAt ??= d.passes(github);
          if (d.passes(github) >= failedAt + 4) failing = false;
        }
      },
      until: () => d.batchOf('web-7') !== undefined,
    });
    assert.equal(orderedWhileFailing, false);
    assert.equal(f.lines.filter((line) => line.includes('502')).length, 1, f.lines.join('\n'));
  });
});
