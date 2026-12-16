// doctor names a Brewery that has the repitch recipe and no schedule for it (#1893): no built-in
// timer opens the learning issue any more, so a foedrum.jsonc written before the schedules opens
// none, and no rack issue after it. It is a problem to fix, never one that stops a command.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { diagnose } from '../../src/cli/doctor.ts';
import type { BreweryFiles } from '../../src/engine/recipe-files.ts';
import { linux } from '../helpers/doctor-facts.ts';
import { config, recipe, serveInputs } from '../helpers/serve-brewery.ts';

const NAMED = 'foedrum.jsonc has no schedule for the repitch recipe';

describe('diagnose and the schedule of the repitch recipe (#1893)', () => {
  const files = serveInputs().files;
  const repitch = JSON.stringify({ ...JSON.parse(recipe), name: 'repitch' });
  const withRepitch = {
    ...files.brewery,
    recipes: [...files.brewery.recipes, { path: 'recipes/repitch.jsonc', text: repitch }],
  };
  const named = (fields: Record<string, unknown>, brewery: BreweryFiles = withRepitch) =>
    diagnose({ ...linux(), config: config(fields), models: files.models, brewery }).problems.filter(
      ({ what }) => what === NAMED,
    );

  it('names it, as a problem that stops nothing, when the file has no schedules', () => {
    const problems = named({});
    assert.equal(problems.length, 1);
    assert.equal(problems[0]?.required, false);
    assert.match(problems[0]?.fix ?? '', /"recipe": "repitch", "every": "28d"/);
  });

  it('names it when the schedules are for other recipes only', () => {
    assert.equal(named({ schedules: [{ recipe: 'stout', every: '7d' }] }).length, 1);
  });

  it('says nothing when a schedule opens the repitch recipe, whatever its other fields', () => {
    assert.deepEqual(named({ schedules: [{ recipe: 'repitch', every: '14d', at: '09:00' }] }), []);
  });

  it('says nothing for a Brewery without the repitch recipe', () => {
    assert.deepEqual(named({}, files.brewery), []);
  });
});
