// A brewer that is held to a commit learns from its prompt when it may end with nothing to change
// (#1689): the work asked for is already in place, or the input does not say what to do. Each such
// default brewer's prompt names the blocker kind `unchanged`, and says when it is for. The Finer of
// `finer-fine` already has its own way, a done out doc with `unchanged`, which stays.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS } from '../../src/engine/brewery-files.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { readDoc } from '../../src/schemas/read.ts';

const folder = join(FOEDRUM_DEFAULTS, 'brewers');

/** The prompt and the guards of the default brewer `name`. */
const brewerOf = (name: string) => {
  const doc = readDoc(readFileSync(join(folder, `${name}.md`), 'utf8'), BrewerFrontmatter);
  assert.ok(doc.valid, `${name}.md does not read`);
  return { body: doc.body, guards: doc.frontmatter.guards ?? [] };
};

describe('the prompts of the brewers held to a commit say when to end with nothing to change (#1689)', () => {
  for (const name of ['gauger', 'cellarman', 'blender', 'finer-polish', 'maltster-survey']) {
    it(`${name}.md names the blocker kind "unchanged", for work already in place or an input that does not say what to do`, () => {
      const { body } = brewerOf(name);
      assert.match(body, /"unchanged"/);
      assert.match(body, /already in place/);
      assert.match(body, /does not say what to do/);
    });
  }

  it('the brewers it covers are held to a commit: regression test', () => {
    for (const name of ['gauger', 'cellarman', 'blender', 'finer-polish', 'maltster-survey']) {
      assert.ok(brewerOf(name).guards.includes('requiresCommits'), name);
    }
  });
});
