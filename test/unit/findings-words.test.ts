// The words after `foedrum answer <issue>` that answer the open findings of a findings stop:
// `fix` and `ignore`, each once, each with comma-separated finding numbers.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findingsWords } from '../../src/cli/findings-words.ts';

const line = 'foedrum answer 31 fix <numbers> ignore <numbers>';

describe('findingsWords (ADR 0469)', () => {
  it('reads fix and ignore with their numbers, in either order', () => {
    assert.deepStrictEqual(findingsWords(['fix', '1,3,6', 'ignore', '2,5,7'], '31'), {
      fix: [1, 3, 6],
      ignore: [2, 5, 7],
    });
    assert.deepStrictEqual(findingsWords(['ignore', '2', 'fix', '10'], '31'), {
      fix: [10],
      ignore: [2],
    });
  });

  it('takes either list left out', () => {
    assert.deepStrictEqual(findingsWords(['fix', '1,2'], '31'), { fix: [1, 2], ignore: [] });
    assert.deepStrictEqual(findingsWords(['ignore', '4'], '31'), { fix: [], ignore: [4] });
  });

  it('reads fix 1,3 ignore 2 as before: regression test', () => {
    assert.deepStrictEqual(findingsWords(['fix', '1,3', 'ignore', '2'], '31'), {
      fix: [1, 3],
      ignore: [2],
    });
  });

  it('reads a word after a fix number with a colon, each word with its numbers', () => {
    assert.deepStrictEqual(findingsWords(['fix', '1:call,3:context', 'ignore', '2'], '31'), {
      fix: [1, 3],
      ignore: [2],
      words: { call: [1], context: [3] },
    });
  });

  it('reads the third word, engine, with its number', () => {
    assert.deepStrictEqual(findingsWords(['fix', '4:engine'], '31'), {
      fix: [4],
      ignore: [],
      words: { engine: [4] },
    });
  });

  it('gathers the numbers of one word, in the order given', () => {
    assert.deepStrictEqual(findingsWords(['fix', '5:call,2:call'], '31'), {
      fix: [5, 2],
      ignore: [],
      words: { call: [5, 2] },
    });
  });

  it('takes a fix number with no word beside numbers with one, and keeps it in fix', () => {
    assert.deepStrictEqual(findingsWords(['fix', '1:call,2,3:engine', 'ignore', '4'], '31'), {
      fix: [1, 2, 3],
      ignore: [4],
      words: { call: [1], engine: [3] },
    });
  });

  it('takes the words whichever order fix and ignore come in', () => {
    assert.deepStrictEqual(findingsWords(['ignore', '2', 'fix', '1:context'], '31'), {
      fix: [1],
      ignore: [2],
      words: { context: [1] },
    });
  });

  // A refusal of the word form names the three words, so a person sees what to type.
  const wordRefusals: [string, string[]][] = [
    ['a word that is not one of the three', ['fix', '1:luck']],
    ['a word in capitals', ['fix', '1:CALL']],
    ['a colon with no word after it', ['fix', '1:']],
    ['a word with no number before it', ['fix', ':call']],
    ['two words on one number', ['fix', '1:call:engine']],
    ['a word with a space before it', ['fix', '1: call']],
    ['an empty item beside a word', ['fix', '1:call,,2']],
    ['a word on an ignored finding', ['ignore', '2:call']],
    ['a word on an ignored finding beside a fix', ['fix', '1', 'ignore', '2:context']],
  ];
  for (const [name, words] of wordRefusals) {
    it(`refuses ${name}, naming context, call and engine`, () => {
      const read = findingsWords(words, '31');
      assert.ok('refused' in read, JSON.stringify(read));
      assert.match(read.refused, /context.*call.*engine/);
      assert.match(read.refused, /foedrum answer 31 /);
    });
  }

  // `all` names every open finding, so a second list beside it is refused with why, not as a typo.
  const allBesideTheOtherList: [string, string[]][] = [
    ['fix all ignore 2', ['fix', 'all', 'ignore', '2']],
    ['ignore all fix 1', ['ignore', 'all', 'fix', '1']],
    ['fix all ignore all', ['fix', 'all', 'ignore', 'all']],
  ];
  for (const [name, words] of allBesideTheOtherList) {
    it(`refuses ${name}, saying all already names every open finding`, () => {
      const read = findingsWords(words, '31');
      assert.ok('refused' in read, JSON.stringify(read));
      assert.match(read.refused, /\ball\b already names every open finding/);
      assert.match(read.refused, /foedrum answer 31 fix/);
    });
  }

  it('refuses all inside a number list with the line to type, as before: regression test', () => {
    const read = findingsWords(['fix', '1,all'], '31');
    assert.ok('refused' in read, JSON.stringify(read));
    assert.ok(read.refused.endsWith(line), read.refused);
  });

  // Each near miss breaks one rule of the form, and is refused with the line to type.
  const refusals: [string, string[]][] = [
    ['a word that is neither fix nor ignore', ['fix', '1', 'retry', '2']],
    ['a word that is neither, first', ['retry', '1']],
    ['fix given twice', ['fix', '1', 'fix', '2']],
    ['ignore given twice', ['ignore', '1', 'ignore', '2']],
    ['a word with no numbers after it', ['fix']],
    ['a word with no numbers after it, after another', ['fix', '1', 'ignore']],
    ['numbers that are words', ['fix', 'one']],
    ['a list that ends with a comma', ['fix', '1,']],
    ['a list that starts with a comma', ['fix', ',1']],
    ['an empty item in a list', ['fix', '1,,2']],
    ['a list separated by semicolons', ['fix', '1;2']],
    ['a list with a space in it', ['fix', '1, 2']],
    ['a negative number', ['fix', '-1']],
    ['a number with a fraction', ['fix', '1.5']],
  ];
  for (const [name, words] of refusals) {
    it(`refuses ${name}`, () => {
      const read = findingsWords(words, '31');
      assert.ok('refused' in read, JSON.stringify(read));
      assert.ok(read.refused.endsWith(line), read.refused);
    });
  }
});
