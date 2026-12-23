// Which shipped recipe steps get house-yeast rules: the steps whose brewer got none take the rules
// of every file, the brewers that asked for every matching rule keep them, and each brewer that
// gets rules says to follow them. Design: docs/design/house-yeast.md.

import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { shippedBrewer } from '../helpers/shipped-brewer.ts';

const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
const { recipes, brewers } = loaded;

/** The shipped steps that take the rules of every file, by recipe. */
const EVERYWHERE: Record<string, readonly string[]> = {
  mash: ['plan', 'lauter'],
  'deep-mash': ['plan', 'lauter'],
  'mash-in': ['innkeep'],
  pint: ['survey', 'map', 'fine', 'blend'],
  'deep-brew': ['survey', 'map', 'fine', 'blend', 'mutants'],
  'dry-hop': ['map', 'polish', 'blend'],
  'infection-check': ['survey', 'map', 'validate', 'fine', 'blend'],
  nip: ['map'],
  repitch: ['crop'],
  'split-batch': ['audit'],
  stocktake: [
    'correctness',
    'security',
    'design-conformance',
    'test-design',
    'necessity',
    'cross-platform',
    'refute',
    'walk-through',
  ],
};
const steps = Object.entries(EVERYWHERE).flatMap(([recipe, ids]) =>
  ids.map((id) => {
    const found = brewers.find(recipe, id);
    assert.ok(found !== undefined, `the shipped ${recipe} has no step ${id}`);
    return { step: `${recipe}/${id}`, found };
  }),
);

const EVERY_MATCHING = [
  'cellarman',
  'gauger',
  'microbiologist-reproduce',
  'nipper',
  'scrivener',
  'taster',
];

describe('the house yeast of the shipped recipes (#845)', () => {
  it('sets everywhere on every shipped step whose brewer got no rules', () => {
    const settings = steps.map(({ step, found }) => [step, found.brewer.houseYeast]);
    assert.deepEqual(
      settings,
      steps.map(({ step }) => [step, 'everywhere']),
    );
  });

  it('names {houseYeast} in the brewer file of every step that takes the rules of every file', () => {
    const without = steps
      .filter(({ found }) => !found.instructions.includes('{houseYeast}'))
      .map(({ found }) => found.brewer.name);
    assert.deepEqual([...new Set(without)], []);
  });

  it('keeps true on the shipped steps of the brewers that asked for every matching rule (regression test)', () => {
    const seen = new Set<string>();
    const files = readdirSync(join(FOEDRUM_DEFAULTS, 'recipes'));
    for (const file of files.filter((name) => name.endsWith('.jsonc'))) {
      const recipe = file.replace(/\.jsonc$/, '');
      for (const id of recipes.find(recipe)?.steps ?? []) {
        const found = brewers.find(recipe, id);
        if (found === undefined || !EVERY_MATCHING.includes(found.brewer.name)) continue;
        assert.equal(found.brewer.houseYeast, true, `${recipe}/${id}`);
        seen.add(found.brewer.name);
      }
    }
    assert.deepEqual([...seen].sort(), EVERY_MATCHING);
  });

  it('leaves the sanitizer, the lab-tech and the watchman without rules (regression test)', () => {
    for (const name of ['sanitizer', 'lab-tech', 'watchman']) {
      assert.equal(shippedBrewer(name).brewer.houseYeast, false, name);
    }
  });
});

describe('the house rules of the brewers that build an order (#830)', () => {
  const NEVER_NARROW = [
    /lessons to respect while you work, not the task and not a list of what to do/,
    /[Tt]he order says what to do: do all of your part of it, also where no rule speaks/,
  ];
  const BEFORE_A_CHANGE = [
    /[Bb]efore any file has changed/,
    /chosen for the files the order is expected to touch/,
  ];
  /** Each brewer, the version its file had before these rules, and what its line says. */
  const BUILDERS = [
    { name: 'gauger', before: 35, says: [...NEVER_NARROW, ...BEFORE_A_CHANGE] },
    { name: 'nipper', before: 5, says: [...NEVER_NARROW, ...BEFORE_A_CHANGE] },
    { name: 'cellarman', before: 43, says: NEVER_NARROW },
    { name: 'microbiologist-reproduce', before: 4, says: [...NEVER_NARROW, ...BEFORE_A_CHANGE] },
  ];

  it('the brewers that build an order say the house rules never narrow it', () => {
    const lacking = BUILDERS.flatMap(({ name, before, says }) => {
      const { brewer, instructions } = shippedBrewer(name);
      const line =
        instructions.split('\n').find((each) => each.includes('**Follow the house rules.**')) ?? '';
      return [
        ...says.filter((pattern) => !pattern.test(line)).map((pattern) => `${name}: ${pattern}`),
        ...(brewer.version > before ? [] : [`${name}: version not above ${before}`]),
      ];
    });
    assert.deepEqual(lacking, []);
  });
});
