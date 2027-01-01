// Which change of a small fix is refused for what it holds. Pure: plain data, no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fixChangeRefusal } from '../../src/engine/fix-change.ts';

const LIMIT = 50;

/** Why a change of one line in `path` is refused. */
const refusalOf = (path: string): string | undefined =>
  fixChangeRefusal([{ path, lines: 1 }], LIMIT);

describe('the change of a small fix', () => {
  // Each kind as Foedrum ships it and as a repository keeps its own.
  for (const [kind, paths] of [
    ['a brewer file', ['defaults/brewers/nipper.md', '.foedrum/brewers/nipper.md']],
    ['a lens', ['defaults/lenses/diff/security.md', '.foedrum/lenses/diff/security.md']],
    ['a recipe', ['defaults/recipes/pint.jsonc', '.foedrum/recipes/pint.jsonc']],
  ] as const) {
    it(`is refused when it holds ${kind}`, () => {
      for (const path of paths) {
        const refused = refusalOf(path) ?? '';
        assert.match(refused, /send-back/, path);
        assert.ok(refused.includes(`(${path})`), refused);
      }
    });
  }

  it('is taken for files whose names only look like text a model reads', () => {
    assert.deepEqual(
      [
        'docs/brewers/nipper.md',
        'src/engine/recipe-files.ts',
        'test/fixtures/lenses.md',
        '.foedrum/test-map.jsonc',
      ].map(refusalOf),
      [undefined, undefined, undefined, undefined],
    );
  });

  it('is taken at as many changed lines as the limit', () => {
    const changed = [
      { path: 'src/price.js', lines: 30 },
      { path: 'test/price.test.js', lines: 20 },
    ];
    assert.equal(fixChangeRefusal(changed, LIMIT), undefined);
  });

  it('is refused one line above the limit, the lines of every file counted, tests included', () => {
    const changed = [
      { path: 'src/price.js', lines: 30 },
      { path: 'test/price.test.js', lines: 21 },
    ];
    assert.match(fixChangeRefusal(changed, LIMIT) ?? '', /changes 51 lines.*send-back/);
  });
});
