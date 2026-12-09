// A blank line is no words: a note whose other lines are all left out gives the brewer no note.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { noteWarning } from '../../src/brewers/note-warning.ts';

const hex = 'a1b2c3d4'.repeat(4);

describe('noteWarning: blank lines beside lines left out', () => {
  it('says the brewer gets no note at all when the lines kept are blank', () => {
    assert.match(noteWarning(`${hex}\n\n  \n${hex}`) ?? '', /no note at all/i);
  });

  it('does not say it when a line with words is kept', () => {
    const warning = noteWarning(`${hex}\n\nThen run the tests`);
    assert.match(warning ?? '', /\b1 line\b/);
    assert.doesNotMatch(warning ?? '', /no note at all/i);
  });
});
