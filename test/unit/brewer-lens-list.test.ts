// A brewer's input from several lenses, joined by commas (ADR 1877): one input that names each, as a
// Taster step's lenses together are. The schema checks every name, and the loader gives the brewer
// each lens and refuses each one it lacks.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type BreweryFile,
  type BreweryFiles,
  type LoadedRecipes,
  loadRecipes,
} from '../../src/engine/recipe-files.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { readDoc } from '../../src/schemas/read.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const brewerTextWith = (from: string): string =>
  brewerText('nipper', { inputs: [{ name: 'lenses', from }] });
const lens = (name: string): BreweryFile => ({
  path: `lenses/diff/${name}.md`,
  text: `Look at ${name}.`,
});
const filesWith = (from: string, lenses: BreweryFile[]): BreweryFiles => ({
  recipes: [
    { path: 'recipes/amber.jsonc', text: recipeText('amber', [brewerStep('nip', 'nipper')]) },
  ],
  brewers: [{ path: 'brewers/nipper.md', text: brewerTextWith(from) }],
  lenses,
});

/** Why a brewer file with the input `from` is refused, or none when it is accepted. */
const refusedAt = (from: string): string[] => {
  const read = readDoc(brewerTextWith(from), BrewerFrontmatter);
  return read.valid ? [] : [read.reason];
};

describe('a brewer input from several lenses joined by commas (ADR 1877)', () => {
  it('is accepted by the schema when each name is a lens of diff/ or plan/', () => {
    assert.deepEqual(refusedAt('lens:diff/security,diff/correctness,plan/coverage'), []);
    assert.deepEqual(refusedAt('lens:diff/security'), []);
  });

  it('is refused by the schema for the one name that is no lens, at the input', () => {
    for (const from of [
      'lens:diff/security,diff/Bad',
      'lens:diff/security,',
      'lens:diff/security,src/security',
      'lens:,diff/security',
    ]) {
      const [reason = ''] = refusedAt(from);
      assert.match(reason, /inputs\.0\.from|inputs\[0\]\.from/, from);
      assert.match(reason, /lenses as diff\/<name> or plan\/<name>/, from);
    }
  });

  it('gives the brewer each lens it names, in the order it names them', () => {
    const result = loadRecipes(
      filesWith('lens:diff/security,diff/correctness', [lens('correctness'), lens('security')]),
    );
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    const found = result.brewers.find('amber', 'nip');
    assert.deepEqual(
      [...(found?.lenses?.entries() ?? [])].map(([name, { text }]) => [name, text]),
      [
        ['diff/security', 'Look at security.'],
        ['diff/correctness', 'Look at correctness.'],
      ],
    );
  });

  it('names each lens the files lack, in one line of the brewer, and none the files have', () => {
    const result: LoadedRecipes = loadRecipes(
      filesWith('lens:diff/ghost,diff/security,diff/phantom', [lens('security')]),
    );
    assert.equal(result.valid, false);
    const problems = result.valid ? [] : result.problems;
    assert.equal(problems.length, 1, problems.join('\n'));
    const [line = ''] = problems;
    assert.match(line, /^brewers\/nipper\.md: /);
    assert.match(line, /from the lens "diff\/ghost"/);
    assert.match(line, /from the lens "diff\/phantom"/);
    assert.doesNotMatch(line, /from the lens "diff\/security"/);
  });
});
