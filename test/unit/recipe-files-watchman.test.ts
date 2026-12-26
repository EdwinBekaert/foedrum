// A Stocktaker step in a parallel group may have `"when": "<watchman step>.<field>"` (#1986): the
// step it names is an earlier one whose brewer is a Watchman, and the field is read as it is, with
// no comparison. Every other `when` on a group's child is refused as before. The Watchman is the
// default brewer of the built-in out doc schema `threat-model`, whose fields the recipe gives.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { brewerText } from '../helpers/brewery-files.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import {
  filesWith,
  GATED,
  group,
  hunter,
  report,
  sceptic,
  watch,
} from '../helpers/security-stocktake.ts';

const AT_STEP = { model: 'standard', effort: 'larger' } as const;
/** A read-only brewer that is neither a Stocktaker nor a Watchman. */
const reporter = { path: 'brewers/reporter.md', text: brewerText('reporter') };

const problemsOf = (steps: readonly unknown[]): readonly string[] => {
  const loaded = loadRecipes(filesWith(steps, [reporter]));
  assert.equal(loaded.valid, false, 'the files should not load');
  return loaded.valid ? [] : loaded.problems;
};

/** The one problem of `steps`, which is one line and names the step `id`. */
const oneLineNaming = (id: string, steps: readonly unknown[]): string => {
  const problems = problemsOf(steps);
  assert.equal(problems.length, 1, problems.join('\n'));
  const line = problems[0] ?? '';
  assert.doesNotMatch(line, /[\r\n]/);
  assert.match(line, new RegExp(`step "${id}"`));
  return line;
};

const gatedBy = (when: string) => group(hunter('security', when), hunter('necessity'));

const refusesWhenOf = (id: string, steps: readonly unknown[]): void => {
  const problems = problemsOf(steps);
  assert.ok(
    problems.some((line) => line.includes(`step "${id}"`) && line.includes('"when"')),
    problems.join('\n'),
  );
};

describe("loadRecipes: a Stocktaker in a group names its Watchman field with 'when' (#1986)", () => {
  it('loads a when on each Stocktaker in a group that names an earlier Watchman step', () => {
    const loaded = loadRecipes(filesWith(GATED));
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  });

  it('a when on a Stocktaker in a group that names no Watchman step is refused', () => {
    const map = brewerStep('map', 'reporter', AT_STEP);
    const line = oneLineNaming('security', [map, gatedBy('map.web'), sceptic, report]);
    assert.match(line, /watchman/i);
  });

  it('still refuses a when that names no step of the recipe', () => {
    const problems = problemsOf([gatedBy('ghost.web'), sceptic, report]);
    assert.match(problems.join('\n'), /ghost/);
  });

  it('refuses a when that names a Watchman step after the group', () => {
    const line = oneLineNaming('security', [gatedBy('watch.web'), watch, sceptic, report]);
    assert.match(line, /watchman/i);
  });

  it('refuses a when that names a step of its own group', () => {
    const line = oneLineNaming('security', [gatedBy('necessity.web'), sceptic, report]);
    assert.match(line, /watchman/i);
  });

  for (const op of ['==', '!=']) {
    it(`a when that compares a threat-model field is refused (${op})`, () => {
      const steps = [watch, gatedBy(`watch.web ${op} 'true'`), sceptic, report];
      assert.match(oneLineNaming('security', steps), /compar/i);
    });
  }

  it("still refuses a when on another brewer's step in a group", () => {
    const other = brewerStep('other', 'reporter', { ...AT_STEP, when: 'watch.web' });
    refusesWhenOf('other', [watch, group(hunter('security'), other), sceptic, report]);
  });

  it('still refuses a when that reads a recipe setting on a Stocktaker in a group', () => {
    refusesWhenOf('security', [gatedBy('recipe.testFirst'), sceptic, report]);
  });

  it("still refuses a when that reads a Watchman's field outside a parallel group", () => {
    const later = brewerStep('later', 'reporter', { ...AT_STEP, when: 'watch.web' });
    refusesWhenOf('later', [watch, group(hunter('security')), later, sceptic, report]);
  });
});

describe('the default Watchman and its out doc schema threat-model (#1986)', () => {
  it('refuses a brewer that declares output.fields under threat-model, whose fields the recipe gives', () => {
    const output = {
      doc: 'own.md',
      schema: 'threat-model',
      fields: { web: { type: 'boolean' } },
    };
    const own = { path: 'brewers/own.md', text: brewerText('own', { output }) };
    const loaded = loadRecipes(filesWith([report], [own]));
    assert.equal(loaded.valid, false);
    assert.match(
      loaded.valid ? '' : loaded.problems.join('\n'),
      /declares output\.fields under the out-doc schema "threat-model"/,
    );
  });

  it('is given the hunters, declares no field of its own, and writes nothing but its out doc', () => {
    const loaded = loadRecipes(filesWith([report]));
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const found = loaded.catalog.brewers.find(({ name }) => name === 'watchman');
    const brewer = found?.brewer ?? assert.fail('the defaults hold no watchman');
    assert.ok(
      brewer.inputs.some(({ name, from }) => name === 'hunters' && from === 'hunters'),
      JSON.stringify(brewer.inputs),
    );
    assert.equal(brewer.output.schema, 'threat-model');
    assert.equal(brewer.output.fields, undefined);
    assert.deepEqual(
      brewer.tools.allow.map(String).sort(),
      [`edit(${brewer.output.doc})`, 'find', 'search', 'read'].sort(),
    );
    assert.deepEqual(brewer.tools.deny.map(String).sort(), ['web-fetch', 'web-search']);
  });
});
