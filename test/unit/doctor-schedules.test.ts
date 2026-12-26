// doctor names a Brewery with a learning or a cleanup recipe that no schedules entry opens, with the
// entry to add: no built-in timer opens their issues (#1893), so a foedrum.jsonc written before the
// entries opens none. It is a problem to fix, never one that stops a command.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { diagnose } from '../../src/cli/doctor.ts';
import type { BreweryFiles } from '../../src/engine/recipe-files.ts';
import { linux } from '../helpers/doctor-facts.ts';
import { config, serveInputs } from '../helpers/serve-brewery.ts';
import { defaultInputs, ownCopy } from '../helpers/turned-off.ts';

/** What doctor says of the recipe `recipe` with no entry. */
const unscheduled = (recipe: string): string =>
  `foedrum.jsonc has no schedule for the ${recipe} recipe`;
const NAMED = unscheduled('repitch');

/** Foedrum's defaults, repitch and rack among them, under the Brewery's own files. */
const { files } = defaultInputs();
/** What doctor says of a schedule that is missing, for the recipe `recipe`. */
const missing = (
  fields: Record<string, unknown>,
  recipe: string,
  brewery: BreweryFiles = files.brewery,
) =>
  diagnose({ ...linux(), config: config(fields), models: files.models, brewery }).problems.filter(
    ({ what }) => what === unscheduled(recipe),
  );

describe('diagnose and the schedule of the repitch recipe (#1893)', () => {
  const named = (fields: Record<string, unknown>, brewery?: BreweryFiles) =>
    missing(fields, 'repitch', brewery);

  it('names it, as a problem that stops nothing, when the file has no schedules', () => {
    const problems = named({});
    assert.equal(problems.length, 1);
    assert.equal(problems[0]?.what, NAMED);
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
    assert.deepEqual(named({}, serveInputs().files.brewery), []);
  });
});

describe('diagnose and the schedules of cleanup and learning recipes', () => {
  const repitch = { recipe: 'repitch', every: '28d' };

  it('doctor gives the rack entry to add to a Brewery that has only repitch', () => {
    const fields = { schedules: [repitch] };
    const problems = missing(fields, 'rack');
    assert.equal(problems.length, 1);
    assert.equal(problems[0]?.required, false);
    assert.ok(
      problems[0]?.fix.includes('{ "recipe": "rack", "every": "28d", "after": "repitch" }'),
      problems[0]?.fix,
    );
    assert.deepEqual(missing(fields, 'repitch'), []);
    const both = { schedules: [repitch, { recipe: 'rack', every: '7d', after: 'repitch' }] };
    assert.deepEqual(missing(both, 'rack'), []);
  });

  it('gives the entries of a learning and a cleanup recipe of any name', () => {
    const brewery = {
      ...files.brewery,
      recipes: [
        ...files.brewery.recipes,
        ownCopy('recipes', 'repitch', 'learn'),
        ownCopy('recipes', 'rack', 'sweep'),
      ],
    };
    const fields = { turnedOff: { recipes: ['repitch', 'rack'] } };
    for (const [recipe, entry] of [
      ['learn', '{ "recipe": "learn", "every": "28d" }'],
      ['sweep', '{ "recipe": "sweep", "every": "28d", "after": "learn" }'],
    ] as const) {
      const [problem] = missing(fields, recipe, brewery);
      assert.ok(problem?.fix.includes(entry), `${recipe}: ${problem?.fix}`);
    }
  });

  it('says nothing of a recipe turned off, and leaves after out when nothing learns', () => {
    const fields = { turnedOff: { recipes: ['repitch'] } };
    assert.deepEqual(missing(fields, 'repitch'), []);
    const [problem] = missing(fields, 'rack');
    assert.ok(problem?.fix.includes('{ "recipe": "rack", "every": "28d" }'), problem?.fix);
    assert.deepEqual(missing({ turnedOff: { recipes: ['repitch', 'rack'] } }, 'rack'), []);
  });
});
