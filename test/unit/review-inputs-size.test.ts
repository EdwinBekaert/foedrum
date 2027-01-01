// What a review reads of a pull request's comments is bounded together, so a few long ones from
// anyone who may comment cannot fill a whole prompt.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { GitHubReads } from '../../src/github/reads.ts';
import { githubReviewInputs } from '../../src/github/review-inputs.ts';

const URL = 'https://github.com/acme/web/pull/1';

/** A comment whose text, with its writer, takes `length` characters. */
const comment = (id: number, length: number) => ({
  id,
  user: { login: 'ann' },
  body: 'x'.repeat(length - 'ann: '.length),
});

const commentsOf = async (comments: unknown[]): Promise<readonly string[]> => {
  const reads = {
    get: async () => ({ status: 200, body: { title: 'T', body: 'B' }, headers: new Headers() }),
    pages: async () => comments,
  } as unknown as GitHubReads;
  return (await githubReviewInputs(reads)(URL, 'the issue', undefined)).comments;
};

describe('the comments a review reads, together', () => {
  it('keeps the newest that fit in 200,000 characters and says how many it left out', async () => {
    // 50 comments of 10,000 characters: the newest 20 fit.
    const found = await commentsOf(Array.from({ length: 50 }, (_, at) => comment(at + 1, 10_000)));

    assert.equal(found.length, 21);
    assert.match(found[0] ?? '', /^Foedrum: oldest comments left out for room, 30 of them$/);
    assert.equal(found.slice(1).join('').length, 20 * 10_000);
  });

  it('keeps comments that fill the room to the character', async () => {
    // 3,392 + 3 x 65,536 = 200,000; no longer one comment is read.
    const found = await commentsOf([
      comment(1, 3_392),
      comment(2, 65_536),
      comment(3, 65_536),
      comment(4, 65_536),
    ]);
    assert.deepEqual(
      found.map((each) => each.length),
      [3_392, 65_536, 65_536, 65_536],
    );
  });

  it('leaves out the oldest comment when it is one character over the room', async () => {
    const found = await commentsOf([
      comment(1, 3_393),
      comment(2, 65_536),
      comment(3, 65_536),
      comment(4, 65_536),
    ]);
    assert.match(found[0] ?? '', /^Foedrum: oldest comments left out for room, 1 of them$/);
    assert.equal(found.length, 4);
  });

  it('keeps no older comment across one that did not fit', async () => {
    // Oldest first: a small one, then four of 65,536. The newest three fit, the fourth does not,
    // and the small one that would fit in what is left is not kept across that gap.
    const found = await commentsOf([
      comment(1, 100),
      comment(2, 65_536),
      comment(3, 65_536),
      comment(4, 65_536),
      comment(5, 65_536),
    ]);

    assert.equal(found.length, 4);
    assert.match(found[0] ?? '', /^Foedrum: oldest comments left out for room, 2 of them$/);
    assert.deepEqual(
      found.slice(1).map((each) => each.length),
      [65_536, 65_536, 65_536],
    );
  });

  it('gives the merge brief none of the 50 comment places', async () => {
    const said = Array.from({ length: 50 }, (_, at) => comment(at + 1, 100 + at));
    const brief = comment(51, 300);
    const reads = {
      get: async () => ({ status: 200, body: { title: 'T', body: 'B' }, headers: new Headers() }),
      pages: async () => [...said, brief],
    } as unknown as GitHubReads;

    const inputs = await githubReviewInputs(reads)(URL, 'the issue', brief.id);

    assert.equal(inputs.brief, `ann: ${brief.body}`);
    assert.deepEqual(
      inputs.comments,
      said.map(({ body }) => `ann: ${body}`),
    );
  });

  it('says nothing of what it left out when it left nothing out', async () => {
    const found = await commentsOf([comment(1, 100)]);
    assert.deepEqual(found, [`ann: ${'x'.repeat(95)}`]);
  });
});
