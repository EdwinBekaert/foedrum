// The cropper's prompt asks for curation of the house yeast (ADR 1189): it reads the house-yeast
// selection lines of its learnings, and proposes merging duplicate rules, combining similar ones and
// retiring one no attempt was given or every reviewer cut, each naming its rules. These pin the words
// of the prompt only; no test can show a model proposes good curation.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';

// A Brewery with no files of its own: only Foedrum's defaults load.
const noFiles = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));

const instructions = (): string => {
  const loaded = loadRecipes(noFiles);
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  const found = loaded.brewers.find('repitch', 'crop') ?? assert.fail('repitch has no crop step');
  return found.instructions;
};

/** The sentences and lines of a prompt, for a test of what it asks. */
const sentencesOf = (text: string) => text.split(/(?<=[.:])\s+|\n/);

const says = (text: string, ...patterns: RegExp[]) =>
  sentencesOf(text).some((sentence) => patterns.every((pattern) => pattern.test(sentence)));

describe("the cropper's prompt asks for curation of the house yeast (ADR 1189)", () => {
  it('asks to merge duplicate rules', () => {
    assert.ok(says(instructions(), /`merge`/, /duplicate/i), 'no sentence merges duplicates');
  });

  it('asks to combine similar rules', () => {
    assert.ok(says(instructions(), /`combine`/, /similar/i), 'no sentence combines similar rules');
  });

  it('asks to retire a rule that no attempt was given, or that every reviewer cut', () => {
    const text = instructions();
    assert.ok(says(text, /`retire`/, /no attempt/i), 'no sentence retires an unused rule');
    assert.ok(
      says(text, /`retire`/, /every reviewer/i, /\bcut\b/i),
      'no sentence retires a cut rule',
    );
  });

  it('asks that each curation names its rules in `rules` and the numbers behind it in its text', () => {
    const text = instructions();
    assert.ok(says(text, /`rules`/, /\bids?\b/i), 'no sentence names the rules field');
    assert.ok(says(text, /\bnumbers?\b/i, /\btext\b/i), 'no sentence asks for the numbers');
  });

  it('says how a house-yeast line of the learnings reads: what the attempt was given and what was cut', () => {
    const text = instructions();
    assert.match(text, /house-yeast/);
    assert.ok(says(text, /\bselected\b/i, /\bcut\b/i), 'no sentence reads the selection line');
  });
});
