// The Blender, Foedrum's default brewer for a merge conflict, and the Blender step of Nip and
// deep-brew (#1402): one job, to conclude the merge in progress with the fewest changed lines, in a
// step that runs only when a conflict route sends the batch to it.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import type { Batch } from '../../src/engine/fold.ts';
import { type LoadedRecipes, loadRecipes } from '../../src/engine/recipe-files.ts';

// A Brewery with no files of its own: only Foedrum's defaults load.
const noFiles = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));

const valid = (result: LoadedRecipes) => {
  assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
  return result;
};

const batch: Batch = {
  id: '12-1',
  issue: 12,
  lane: { kind: 'brewing' },
  rewinds: [],
  steps: new Map(),
};

const OPEN = 'open-pull-request';

describe('the default Blender (#1402)', () => {
  const blender = (recipe: string) => {
    const found = valid(loadRecipes(noFiles)).brewers.find(recipe, 'blend');
    assert.ok(found !== undefined, `${recipe} has no blend step`);
    return found;
  };

  for (const recipe of ['nip', 'deep-brew']) {
    it(`is the brewer of ${recipe}'s blend step, on the strong model`, () => {
      const { brewer } = blender(recipe);
      assert.equal(brewer.name, 'blender');
      assert.equal(brewer.model, 'strong');
    });
  }

  it('writes commits in the task tree, and its attempt is checked for the older tests as the Cellarman does', () => {
    const { brewer } = blender('nip');
    assert.equal(brewer.produces, 'commits');
    assert.equal(brewer.access, 'write');
    assert.equal(brewer.tree, 'task');
    assert.equal(brewer.git?.commit, true);
    assert.ok(brewer.guards.includes('requiresCommits'), JSON.stringify(brewer.guards));
    // The guard has the exception for a merge commit's resolution (ADR 0485).
    assert.ok(brewer.guards.includes('testsUnchanged'), JSON.stringify(brewer.guards));
  });

  it('gets the order and the route input, and no map, plan entry, tests, release, house rules or test-changed input', () => {
    const { brewer } = blender('nip');
    assert.deepEqual(
      brewer.inputs.map(({ name }) => name),
      ['order'],
    );
    assert.notEqual(brewer.houseYeast, true);
  });

  it('says its one job: conclude the merge in progress, git add and git commit, never abort it', () => {
    const { instructions } = blender('nip');
    assert.match(instructions, /\{order\}/);
    assert.match(instructions, /fewest/i);
    assert.match(instructions, /git add/);
    assert.match(instructions, /git commit/);
    assert.match(instructions, /never abort/i);
  });

  it('keeps both sides of each conflicting hunk, and writes no refactor, new code or new test', () => {
    const { instructions } = blender('nip');
    assert.match(instructions, /both sides/i);
    assert.match(instructions, /refactor/i);
    assert.match(instructions, /new test/i);
  });

  it("ends blocked with findings, naming the hunk and why, when a hunk cannot be combined without rewriting the batch's logic", () => {
    const { instructions } = blender('nip');
    assert.match(instructions, /"blockerKind": "findings"/);
    assert.match(instructions, /hunk/i);
    assert.match(instructions, /rewrit/i);
  });

  it('resolves a conflicting test file in the merge commit, which the tests guard does not read (ADR 0485)', () => {
    const { instructions } = blender('nip');
    assert.match(instructions, /test file/i);
    assert.match(instructions, /merge commit/i);
  });

  it('is a file of defaults/brewers, as the defaults table says', () => {
    const file = join(FOEDRUM_DEFAULTS, 'brewers', 'blender.md');
    assert.ok(existsSync(file), `no ${file}`);
    const text = readFileSync(file, 'utf8');
    assert.match(text, /"name": "blender"/);
  });
});

describe('the Blender step of Nip and deep-brew (#1402)', () => {
  const recipe = (name: string) => {
    const found = valid(loadRecipes(noFiles)).recipes.find(name);
    assert.ok(found !== undefined, `no recipe ${name}`);
    return found;
  };

  for (const name of ['nip', 'deep-brew']) {
    it(`${name} has the blend step right before green, passed over in the normal order`, () => {
      const steps = recipe(name).steps;
      assert.equal(steps.indexOf('green'), steps.indexOf('blend') + 1, steps.join(', '));
      assert.equal(typeof recipe(name).skip(batch, 'blend'), 'string');
      assert.equal(recipe(name).skip(batch, 'green'), undefined);
    });

    it(`${name} sends a conflict at green and a conflict on the open pull request to blend, three rounds each`, () => {
      const found = recipe(name);
      assert.equal(found.routesTo('green', 'conflict'), 'blend');
      assert.equal(found.maxRounds('green', 'conflict'), 3);
      assert.equal(found.routesTo(OPEN, 'conflict'), 'blend');
      assert.equal(found.maxRounds(OPEN, 'conflict'), 3);
    });

    it(`${name} keeps the failing-check routes to the Cellarman, with their rounds: regression test`, () => {
      const found = recipe(name);
      assert.equal(found.routesTo('green', 'failed'), 'implement');
      assert.equal(found.maxRounds('green', 'failed'), 2);
      assert.equal(found.routesTo(OPEN, 'pull_request'), 'implement');
      assert.equal(found.maxRounds(OPEN, 'pull_request'), 2);
    });

    it(`${name} merges the base at green, never at blend (ADR 0164): regression test`, () => {
      const found = recipe(name);
      assert.equal(found.mergesBase('green'), true);
      assert.equal(found.mergesBase('blend'), false);
    });
  }
});

describe('the default Cellarman after the Blender takes the merge over (#1402)', () => {
  const cellarman = () => {
    const found = valid(loadRecipes(noFiles)).brewers.find('nip', 'implement');
    assert.ok(found !== undefined, 'nip has no implement step');
    return found;
  };

  it('has no instruction about a conflict or a merge in its prompt', () => {
    const { instructions } = cellarman();
    assert.doesNotMatch(instructions, /conflict/i);
    assert.doesNotMatch(instructions, /merge commit/i);
    assert.doesNotMatch(instructions, /base merge/i);
  });

  it('still keeps the older tests, and says what its blocked ending names: regression test', () => {
    const { instructions } = cellarman();
    assert.match(instructions, /\*\*Keep the older tests\.\*\*/);
    assert.match(instructions, /"blockerKind": "findings"/);
  });

  it('raises the version of the default Cellarman, whose prompt changed a fifth time', () => {
    assert.ok(cellarman().brewer.version > 30, String(cellarman().brewer.version));
  });
});
