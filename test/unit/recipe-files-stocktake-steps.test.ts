// A stocktake's report finds each Stocktaker's findings in the step named for its lens and the
// sceptic's answers in the step `refute`, so the loader refuses a stocktake recipe it could not
// report. No process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { brewerText } from '../helpers/brewery-files.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { filesWith, group, hunter, report, sceptic } from '../helpers/security-stocktake.ts';

const AT_STEP = { model: 'standard', effort: 'larger' } as const;
const webHunter = brewerStep('web-hunter', 'stocktaker', { ...AT_STEP, lens: 'diff/security' });
const reporter = { path: 'brewers/reporter.md', text: brewerText('reporter') };

const problemsOf = (steps: readonly unknown[]): readonly string[] => {
  const loaded = loadRecipes(filesWith(steps, [reporter]));
  return loaded.valid ? [] : loaded.problems;
};

const RECIPE = 'recipes/security-stocktake.jsonc';
const MISNAMED = `${RECIPE}: step "web-hunter" is a Stocktaker of the lens "diff/security": the stocktake's report finds its findings by the lens's name, so give the step the id "security"`;
const NO_SCEPTIC = `${RECIPE}: it is a stocktake with no step "refute" whose brewer answers with the out doc schema "refutation", where the report reads the sceptic's answers`;

describe('loadRecipes: a stocktake recipe its report could not read', () => {
  it('refuses a Stocktaker step whose id is not the name of its lens', () => {
    const steps = [group(webHunter, hunter('necessity')), sceptic, report];
    assert.deepEqual(problemsOf(steps), [MISNAMED]);
  });

  it('refuses one with no step refute', () => {
    assert.deepEqual(problemsOf([group(hunter('security')), report]), [NO_SCEPTIC]);
  });

  it('refuses one whose step refute has a brewer that is no sceptic', () => {
    const other = brewerStep('refute', 'reporter', AT_STEP);
    assert.deepEqual(problemsOf([group(hunter('security')), other, report]), [NO_SCEPTIC]);
  });

  it('names both at once', () => {
    assert.deepEqual(problemsOf([group(webHunter), report]), [MISNAMED, NO_SCEPTIC]);
  });

  it('loads such steps in a recipe with no writeReport step, which is no stocktake', () => {
    assert.deepEqual(problemsOf([group(webHunter)]), []);
  });
});
