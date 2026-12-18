// The one pull request whose Tasters the guest-tasting recipe skips: a Dependabot bump inside the
// repository, proven by what GitHub says of it (its author, where its head branch lives, who
// committed each commit and whether GitHub verified it, and every file it changes), never by its
// title or body. Each condition is needed: one test takes one away from a bump that passes.
// Pure: plain facts, no GitHub.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type BumpFacts, skipsTasters } from '../../src/engine/guest-tasting.ts';

const DEPENDABOT = 'dependabot[bot]';

/** A bump that meets every condition: two commits, each Dependabot's and verified, two manifests. */
const bump = (more: Partial<BumpFacts> = {}): BumpFacts => ({
  author: DEPENDABOT,
  headRepo: 'acme/web',
  baseRepo: 'acme/web',
  commits: [
    { committer: DEPENDABOT, verified: true },
    { committer: DEPENDABOT, verified: true },
  ],
  files: ['package.json', 'package-lock.json'],
  ...more,
});

describe('skipsTasters, the Dependabot skip of the guest-tasting recipe', () => {
  it('skips the Tasters of a bump that meets every condition', () => {
    assert.equal(skipsTasters(bump()), true);
  });

  it('skips them for a manifest and a lock file in a folder, as a monorepo keeps them', () => {
    assert.equal(
      skipsTasters(bump({ files: ['packages/api/package.json', 'package-lock.json'] })),
      true,
    );
  });

  it('takes the two repositories for one when only their case differs, as GitHub does', () => {
    assert.equal(skipsTasters(bump({ headRepo: 'Acme/Web', baseRepo: 'acme/web' })), true);
  });

  describe('the author', () => {
    for (const author of ['bob', 'dependabot', 'dependabot-preview[bot]', 'not-dependabot[bot]']) {
      it(`keeps the Tasters for a pull request opened by ${author}`, () => {
        assert.equal(skipsTasters(bump({ author })), false);
      });
    }

    it('keeps the Tasters for a login that only starts with the bot name', () => {
      assert.equal(skipsTasters(bump({ author: `${DEPENDABOT}-fork` })), false);
    });
  });

  describe('the repository of the head branch', () => {
    it('keeps the Tasters for a bump from a fork', () => {
      assert.equal(skipsTasters(bump({ headRepo: 'mallory/web' })), false);
    });

    it('keeps the Tasters when a fork only shares the repository name', () => {
      assert.equal(skipsTasters(bump({ headRepo: 'acme/web-fork' })), false);
    });
  });

  describe('the commits', () => {
    it('keeps the Tasters when a commit was committed by someone else', () => {
      assert.equal(
        skipsTasters(
          bump({
            commits: [
              { committer: DEPENDABOT, verified: true },
              { committer: 'mallory', verified: true },
            ],
          }),
        ),
        false,
      );
    });

    it('keeps the Tasters when a commit is not verified', () => {
      assert.equal(
        skipsTasters(
          bump({
            commits: [
              { committer: DEPENDABOT, verified: true },
              { committer: DEPENDABOT, verified: false },
            ],
          }),
        ),
        false,
      );
    });

    it('keeps the Tasters when the only commit is not verified', () => {
      assert.equal(
        skipsTasters(bump({ commits: [{ committer: DEPENDABOT, verified: false }] })),
        false,
      );
    });

    it('keeps the Tasters when GitHub names no commit, since nothing then proves who wrote the change', () => {
      assert.equal(skipsTasters(bump({ commits: [] })), false);
    });

    it('keeps the Tasters when a human commit comes after the bot ones on the same branch', () => {
      const bot = { committer: DEPENDABOT, verified: true };
      assert.equal(
        skipsTasters(bump({ commits: [bot, bot, { committer: 'mallory', verified: true }] })),
        false,
      );
    });
  });

  describe('the files', () => {
    it('keeps the Tasters when the bump changes a source file beside its manifests', () => {
      assert.equal(
        skipsTasters(bump({ files: ['package.json', 'package-lock.json', 'src/main.ts'] })),
        false,
      );
    });

    it('keeps the Tasters when it changes a script a setup or a check runs', () => {
      assert.equal(
        skipsTasters(bump({ files: ['package.json', 'scripts/postinstall.js'] })),
        false,
      );
    });

    it('keeps the Tasters when GitHub lists no file, since nothing then proves what changed', () => {
      assert.equal(skipsTasters(bump({ files: [] })), false);
    });

    it('keeps the Tasters when one file among hundreds is no manifest', () => {
      const manifests = Array.from({ length: 300 }, (_, index) => `apps/app${index}/package.json`);
      assert.equal(skipsTasters(bump({ files: manifests })), true);
      assert.equal(skipsTasters(bump({ files: [...manifests, 'apps/app0/index.js'] })), false);
    });
  });
});
