// The question contract of every brewer's prompt: a question names what it is about, so that its
// answer still makes sense on the batch's decisions list, read by a later brewer without the run that
// asked it.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { outDocContract } from '../../src/brewers/attempt-session.ts';

const oneLine = (text: string): string => text.replace(/\s+/g, ' ');

describe('the question contract of the out doc', () => {
  it('the question contract asks for a question that names what it is about', () => {
    for (const commits of [false, true]) {
      const contract = oneLine(outDocContract('brew.md', commits));
      assert.match(contract, /\bquestion\b[^.]*\bname what it is about\b/i, contract);
      assert.match(contract, /\bdecisions list\b/i, contract);
    }
  });
});
