// How long an option of a question is in the status comment (ADR 0908h): one option up to 3,000
// characters, but the options shown of all its questions share 30,000, so the comment stays within
// GitHub's limit when a brewer asks ten questions of ten long options. The expected lines are
// written out here, not read back from the code under test.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { statusCommentOf } from '../helpers/status-comment.ts';
import { stuckBatch } from '../helpers/stuck-reasons.ts';

const ANSWER = ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'] as const;

const commentOf = (questions: { q: string; options: string[] }[]) =>
  statusCommentOf(
    stuckBatch(
      {
        kind: 'needs_input',
        stepId: 'crop',
        questions: questions.map(({ q, options }) => ({
          q,
          options,
          recommended: 'none',
          whyBlocking: 'x',
        })),
      },
      ANSWER,
    ),
  );

describe('the status comment: the options of its questions share a budget (ADR 0908h)', () => {
  it('cuts each of a hundred shown options to 300 characters, ending in an ellipsis', () => {
    // Words, since a long run of one character reads as a secret and is left out.
    const long = 'lorem ipsum '.repeat(100).trim();
    const questions = Array.from({ length: 12 }, (_, n) => ({
      q: `Question ${n + 1}`,
      options: Array.from({ length: 11 }, () => long),
    }));
    const text = commentOf(questions);
    const cut = `${long.slice(0, 299)}…`;
    const line = (n: number) =>
      `- Question ${n} Options: ${Array(10).fill(cut).join(', ')}, and 1 more options (recommended: none)`;
    for (const n of [1, 5, 10]) assert.ok(text.includes(line(n)), `question ${n}`);
    assert.match(text, /- and 2 more questions/);
    assert.doesNotMatch(text, /Question 11/);
  });

  it('keeps an option of 1,000 characters whole when its question is the only one', () => {
    const long = 'lorem ipsum '.repeat(83).trim();
    assert.equal(long.length, 995);
    const text = commentOf([{ q: 'Which?', options: [long, 'none'] }]);
    assert.ok(text.includes(`Options: ${long}, none (recommended: none)`), text);
  });
});
