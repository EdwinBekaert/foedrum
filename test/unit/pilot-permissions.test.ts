// What a pilot's attempt may do where the repository names commands of its own: the order's text
// reaches the Pilot's brewers, so they get none of them.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { attemptPermissions } from '../../src/brewers/attempt-session.ts';
import { readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { toolsOf } from '../../src/schemas/primitives.ts';

const root = join(import.meta.dirname, '..', '..');
const REPO_TOOLS = ['run(npm test*)', 'powershell(npm test*)'];

/** The rules of the attempt of a default recipe's step, in a repository that names commands. */
const allowed = (recipe: string, step: string): readonly string[] => {
  const loaded = loadRecipes(readBreweryFiles(join(root, 'no-brewery')));
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  const found = loaded.brewers.find(recipe, step) ?? assert.fail(`no brewer on ${recipe} ${step}`);
  return attemptPermissions(found.brewer, REPO_TOOLS, true, {}, {}).allow;
};

describe("a pilot's permissions in a repository that names commands", () => {
  for (const step of ['formulate', 'trial']) {
    it(`gives ${step}'s attempt no shell`, () => {
      assert.deepEqual(toolsOf(allowed('pilot-batch', step)).sort(), [
        'edit',
        'find',
        'helpers',
        'read',
        'search',
      ]);
    });
  }

  it("gives the panel's attempt no command of the repository, whose text reaches it too", () => {
    const allow = allowed('pilot-batch', 'panel');
    assert.ok(allow.includes('read'), allow.join(', '));
    assert.deepEqual(
      toolsOf(allow).filter((tool) => tool === 'run' || tool === 'powershell'),
      [],
    );
  });

  it("still gives another read-only brewer the repository's commands", () => {
    const allow = allowed('pint', 'map');
    assert.deepEqual(
      REPO_TOOLS.filter((rule) => allow.includes(rule)),
      REPO_TOOLS,
    );
  });
});
