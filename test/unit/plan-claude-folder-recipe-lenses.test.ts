// The plan lens that tells a reviewer a change under `.claude/` is a person's entry is one that every
// planning recipe runs (ADR 1266): Mash's three lenses as well as Deep-mash's seven.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS } from '../../src/engine/brewery-files.ts';

/** The plan lenses a default recipe names, by file name. */
const lensesOf = (recipe: string): string[] => {
  const text = readFileSync(join(FOEDRUM_DEFAULTS, 'recipes', `${recipe}.jsonc`), 'utf8');
  return [...text.matchAll(/"lens": "plan\/([a-z-]+)"/g)].map(([, name]) => name ?? '');
};

/** Whether the plan lens `name` names `.claude/` as a person's change on one line. */
const tellsOfClaudeFolder = (name: string): boolean =>
  readFileSync(join(FOEDRUM_DEFAULTS, 'lenses', 'plan', `${name}.md`), 'utf8')
    .split('\n')
    .some((line) => line.includes('`.claude/`') && /person/.test(line));

describe('the plan lenses of a planning recipe on a change under .claude/ (#1266)', () => {
  for (const recipe of ['mash', 'deep-mash']) {
    it(`has a lens of ${recipe} that reports a brewed sub-order under .claude/`, () => {
      const names = lensesOf(recipe);
      assert.ok(names.length >= 3, `${recipe} names ${names.length} plan lenses`);
      assert.ok(names.some(tellsOfClaudeFolder), `no plan lens of ${recipe} names .claude/`);
    });
  }

  it('finds no such line in a lens that no planning recipe runs: near miss', () => {
    assert.equal(tellsOfClaudeFolder('sizing'), false);
  });
});
