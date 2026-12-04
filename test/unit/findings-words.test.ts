// The words after `foedrum answer <issue>` that answer the open findings of a findings stop
// (ADR 0469): `fix` and `ignore`, each once, each with comma-separated finding numbers.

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
