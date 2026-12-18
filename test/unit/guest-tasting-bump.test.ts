// The one pull request whose Tasters the guest-tasting recipe skips: a Dependabot bump inside the
// repository, proven by what GitHub says of it (its author, where its head branch lives, who wrote
// and who committed each commit and whether GitHub verified it, and every file it changes), never
// by its title or body. GitHub gives a commit Dependabot makes the committer `web-flow`, not
// `dependabot[bot]`. Each condition is needed: one test takes one away from a bump that passes.
// Pure: plain facts, no GitHub.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { skipsTasters } from '../../src/engine/guest-tasting.ts';
import { bumpCommit, bumpFacts, DEPENDABOT, WEB_FLOW } from '../helpers/bump-facts.ts';

describe('skipsTasters, the Dependabot skip of the guest-tasting recipe', () => {
  it('skips the Tasters of a bump that meets every condition', () => {
    assert.equal(skipsTasters(bumpFacts()), true);
  });

  it('skips them for a manifest and a lock file in a folder, as a monorepo keeps them', () => {
    assert.equal(
      skipsTasters(bumpFacts({ files: ['packages/api/package.json', 'package-lock.json'] })),
      true,
    );
  });

  it('takes the two repositories for one when only their case differs, as GitHub does', () => {
    assert.equal(skipsTasters(bumpFacts({ headRepo: 'Acme/Web', baseRepo: 'acme/web' })), true);
  });

  describe('the author', () => {
    for (const author of ['bob', 'dependabot', 'dependabot-preview[bot]', 'not-dependabot[bot]']) {
      it(`keeps the Tasters for a pull request opened by ${author}`, () => {
        assert.equal(skipsTasters(bumpFacts({ author })), false);
      });
    }

    it('keeps the Tasters for a login that only starts with the bot name', () => {
      assert.equal(skipsTasters(bumpFacts({ author: `${DEPENDABOT}-fork` })), false);
    });
  });

  describe('the repository of the head branch', () => {
    it('keeps the Tasters for a bump from a fork', () => {
      assert.equal(skipsTasters(bumpFacts({ headRepo: 'mallory/web' })), false);
    });

    it('keeps the Tasters when a fork only shares the repository name', () => {
      assert.equal(skipsTasters(bumpFacts({ headRepo: 'acme/web-fork' })), false);
    });
  });

  describe('the commits: each written by Dependabot, committed by web-flow and verified', () => {
    /**
     * The same bump with `commits` instead keeps the Tasters. The bump with every commit as it
     * should be skips them first, so the case differs from it by its commits alone.
     */
    const keepsFor = (commits: ReturnType<typeof bumpCommit>[]) => {
      assert.equal(skipsTasters(bumpFacts()), true);
      assert.equal(skipsTasters(bumpFacts({ commits })), false);
    };

    it('skips them when the only commit is Dependabot-authored, web-flow-committed and verified', () => {
      assert.equal(skipsTasters(bumpFacts({ commits: [bumpCommit()] })), true);
    });

    it('keeps the Tasters when a commit was committed by dependabot[bot] itself, which GitHub does not name for its own commits', () => {
      keepsFor([bumpCommit(), bumpCommit({ committer: DEPENDABOT })]);
    });

    it('keeps the Tasters when the only commit names dependabot[bot] as author and as committer', () => {
      keepsFor([bumpCommit({ committer: DEPENDABOT })]);
    });

    it('keeps the Tasters when a person authored a commit that web-flow committed, as GitHub does for an edit in its web page', () => {
      keepsFor([bumpCommit(), bumpCommit({ author: 'mallory' })]);
    });

    it('keeps the Tasters when the only commit is a person’s, committed by web-flow and verified', () => {
      keepsFor([bumpCommit({ author: 'mallory' })]);
    });

    it('keeps the Tasters when a commit was committed by someone else', () => {
      keepsFor([bumpCommit(), bumpCommit({ committer: 'mallory' })]);
    });

    it('keeps the Tasters when a commit is not verified', () => {
      keepsFor([bumpCommit(), bumpCommit({ verified: false })]);
    });

    it('keeps the Tasters when the only commit is not verified', () => {
      keepsFor([bumpCommit({ verified: false })]);
    });

    for (const login of [`${WEB_FLOW}-fork`, 'web-flow2', 'not-web-flow', 'Web-Flow']) {
      it(`keeps the Tasters when a commit was committed by ${login}, which only looks like web-flow`, () => {
        keepsFor([bumpCommit({ committer: login })]);
      });
    }

    for (const login of [
      'dependabot',
      `${DEPENDABOT}-fork`,
      'dependabot-preview[bot]',
      'Dependabot[bot]',
    ]) {
      it(`keeps the Tasters when a commit was authored by ${login}, which only looks like Dependabot`, () => {
        keepsFor([bumpCommit({ author: login })]);
      });
    }

    it('keeps the Tasters when GitHub links a commit to no author account, which it gives as no login', () => {
      keepsFor([bumpCommit({ author: '' })]);
    });

    it('keeps the Tasters when GitHub links a commit to no committer account, which it gives as no login', () => {
      keepsFor([bumpCommit({ committer: '' })]);
    });

    it('keeps the Tasters when GitHub names no commit, since nothing then proves who wrote the change', () => {
      assert.equal(skipsTasters(bumpFacts()), true);
      assert.equal(skipsTasters(bumpFacts({ commits: [] })), false);
    });

    it('keeps the Tasters when a human commit comes after the bot ones on the same branch', () => {
      keepsFor([
        bumpCommit(),
        bumpCommit(),
        bumpCommit({ author: 'mallory', committer: 'mallory' }),
      ]);
    });
  });

  describe('the files', () => {
    it('keeps the Tasters when the bump changes a source file beside its manifests', () => {
      assert.equal(
        skipsTasters(bumpFacts({ files: ['package.json', 'package-lock.json', 'src/main.ts'] })),
        false,
      );
    });

    it('keeps the Tasters when it changes a script a setup or a check runs', () => {
      assert.equal(
        skipsTasters(bumpFacts({ files: ['package.json', 'scripts/postinstall.js'] })),
        false,
      );
    });

    it('keeps the Tasters when GitHub lists no file, since nothing then proves what changed', () => {
      assert.equal(skipsTasters(bumpFacts({ files: [] })), false);
    });

    it('keeps the Tasters when one file among hundreds is no manifest', () => {
      const manifests = Array.from({ length: 300 }, (_, index) => `apps/app${index}/package.json`);
      assert.equal(skipsTasters(bumpFacts({ files: manifests })), true);
      assert.equal(skipsTasters(bumpFacts({ files: [...manifests, 'apps/app0/index.js'] })), false);
    });
  });
});
