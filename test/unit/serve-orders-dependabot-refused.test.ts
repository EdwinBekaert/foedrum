// Serve orders only a pull request `skipsTasters` proves (ADR 1880): opened by Dependabot, its head
// branch in the repository itself, every commit authored by Dependabot, committed by web-flow and
// verified, every file a manifest or lock file. Anything else, a person's pull request too, is
// never ordered by serve, and a pull request a person did not open reads no more than it must.
// Each case opens one beside a proven bump, which the same passes order. Serve's whole loop over an
// in-memory store, fake worktrees and a fake GitHub; no process and no network.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { WEB_FLOW } from '../helpers/bump-facts.ts';
import type { FakeApiPull } from '../helpers/fake-github-api.ts';
import { CLAIM_REF, dependabotServe } from '../helpers/serve-dependabot.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';

/** `count` files GitHub lists, each a package.json in a folder of its own. */
const manifests = (count: number): unknown[] =>
  Array.from({ length: count }, (_, at) => ({ filename: `packages/p${at}/package.json` }));

describe('serve orders no pull request GitHub does not prove a bump', () => {
  const f = serveFixture();
  const d = dependabotServe(f);

  const cases: [string, Partial<FakeApiPull>][] = [
    ['a commit another account committed', { commits: [d.commit('mallory')] }],
    [
      'a commit GitHub did not verify',
      { commits: [d.commit(WEB_FLOW, { commit: { verification: { verified: false } } })] },
    ],
    [
      'a commit another account authored',
      { commits: [d.commit(WEB_FLOW, { author: { login: 'mallory' } })] },
    ],
    [
      'a script among the files it changes',
      { files: [{ filename: 'package.json' }, { filename: 'scripts/postinstall.js' }] },
    ],
    ['a head branch in a fork', { headRepo: 'mallory/web' }],
    ['a person as its author', { author: 'bob' }],
    [
      'more than 250 commits, which GitHub does not list whole',
      { commits: Array.from({ length: 251 }, () => d.commit(WEB_FLOW)) },
    ],
    ['more than 250 files, each a manifest', { files: manifests(251) }],
  ];
  for (const [fact, pull] of cases) {
    it(`orders nothing of a pull request with ${fact}, and orders the proven bump beside it`, async () => {
      const github = d.fresh();
      d.open(github, 7, pull);
      d.open(github, 8);
      await d.serve(github, {
        until: d.settledAfter(github, () => d.batchOf('web-8') !== undefined),
      });
      assert.deepStrictEqual(d.idsOf(7), []);
      assert.equal(github.refs.has(CLAIM_REF(7)), false);
      assert.equal(github.pulls.find(({ number }) => number === 7)?.labels, undefined);
    });
  }

  it('orders a bump of exactly 250 commits, the most GitHub lists', async () => {
    const github = d.fresh();
    d.open(github, 7, { commits: Array.from({ length: 250 }, () => d.commit(WEB_FLOW)) });
    await d.serve(github, { until: () => d.batchOf('web-7') !== undefined });
    assert.deepStrictEqual(d.idsOf(7), ['web-7']);
  });

  it('orders a bump of exactly 250 files, each a manifest', async () => {
    const github = d.fresh();
    d.open(github, 7, { files: manifests(250) });
    await d.serve(github, { until: () => d.batchOf('web-7') !== undefined });
    assert.deepStrictEqual(d.idsOf(7), ['web-7']);
  });

  it("reads the facts of a pull request only when Dependabot opened it: a person's costs no read of commits or files", async () => {
    const github = d.fresh();
    d.open(github, 7, { author: 'bob' });
    d.open(github, 8);
    await d.serve(github, {
      until: d.settledAfter(github, () => d.batchOf('web-8') !== undefined),
    });
    assert.deepStrictEqual(
      github.requests.filter((request) => /\/pulls\/7\/(?:commits|files)/.test(request)),
      [],
    );
  });

  it('regression: a pull request a person labelled with the intake label is no order of serve', async () => {
    const github = d.fresh();
    d.open(github, 7, { author: 'bob', labels: ['foedrum'], commits: [], files: [] });
    await d.serve(github, { until: d.morePasses(github, 4) });
    // The passes listed the repository's issues by the intake label, and left this one.
    assert.ok(d.passes(github) >= 4, github.requests.join('\n'));
    assert.deepStrictEqual(d.idsOf(7), []);
    assert.equal(github.refs.has(CLAIM_REF(7)), false);
  });
});
