// The Taster that reads the Gauger's tests before any code is written knows two things (#1282,
// ADR 0493, amending ADR 0463): a new test that fails at HEAD is the red step working, never a
// finding by itself, and a test is judged against the order, never against an ADR or design page the
// batch itself added. Read from the default recipes as loaded, no process starts (ADR 0021).

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';

const noFiles = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));
const docs = join(FOEDRUM_DEFAULTS, '..', 'docs');

// What the Taster of `taste-tests` reads as its instructions: its brewer file's body and the text of
// each lens its step reviews through. The rule may sit in either.
const tasterPrompt = (recipe: string): string => {
  const recipes = loadRecipes(noFiles);
  assert.ok(recipes.valid, recipes.valid ? '' : recipes.problems.join('\n'));
  const step =
    recipes.brewers.find(recipe, 'taste-tests') ?? assert.fail(`no ${recipe}/taste-tests`);
  return [step.instructions, ...[...(step.lenses?.values() ?? [])].map((lens) => lens.text)].join(
    '\n\n',
  );
};

const RECIPES = ['deep-brew', 'nip'] as const;

// A failed `assert.match` prints the whole text it searched. A prompt holds the lens's own words,
// among them "a missing file, import or compile error", which the red proof would take for a load
// error of the run, so a failure here names the pattern and its source, never the text.
const says = (text: string, pattern: RegExp, source: string): void => {
  assert.ok(pattern.test(text), `${source} has no text that matches ${pattern}`);
};

describe("the taste-tests Taster's prompt (#1282, ADR 0493)", () => {
  it('says a new test that fails at HEAD before the code exists is the red step working', () => {
    for (const recipe of RECIPES) {
      says(tasterPrompt(recipe), /new test that fails at HEAD[^\n]*red step working/i, recipe);
    }
  });

  it('says such a failing test is never a finding by itself', () => {
    for (const recipe of RECIPES) {
      says(tasterPrompt(recipe), /never a finding by itself/i, recipe);
    }
  });

  it('says whether a test asks for the right behaviour is judged against the order', () => {
    for (const recipe of RECIPES) {
      says(
        tasterPrompt(recipe),
        /whether a test asks for the right behaviour is judged against the order/i,
        recipe,
      );
    }
  });

  it('says never against an ADR or design page the batch itself added', () => {
    for (const recipe of RECIPES) {
      says(
        tasterPrompt(recipe),
        /never against an ADR or design page the batch (?:itself )?(?:added|wrote)/i,
        recipe,
      );
    }
  });

  it('still names a red for the wrong reason a finding: a missing import, a stub that returns a value (regression test)', () => {
    for (const recipe of RECIPES) {
      const prompt = tasterPrompt(recipe);
      says(prompt, /Red for the wrong reason/, recipe);
      says(prompt, /a red caused by a missing file, import or compile error/, recipe);
      says(prompt, /a stub that returns a value/, recipe);
    }
  });
});

describe('the test-first design page and the decision record of the rule (#1282)', () => {
  it('says on the tasting page that a failing new test is the red step and the order is the standard', () => {
    const text = readFileSync(join(docs, 'design', 'recipes', 'tasting.md'), 'utf8');
    says(text, /new test that fails at HEAD[^\n]*red step working/i, 'the tasting page');
    says(
      text,
      /never against an ADR or design page the batch (?:itself )?(?:added|wrote)/i,
      'the tasting page',
    );
  });

  const record = () => {
    const folder = join(docs, 'adr');
    const [name] = readdirSync(folder).filter((file) => /^0493-.+\.md$/.test(file));
    assert.ok(name !== undefined, 'docs/adr has no record 0493');
    return readFileSync(join(folder, name), 'utf8');
  };

  it('is ADR 0493, accepted, and amends ADR 0463', () => {
    const lines = record().split('\n');
    says(lines[0] ?? '', /^# 0493\. \S/, 'line 1 of ADR 0493');
    says(
      lines[2] ?? '',
      /^Date: \d{4}-\d{2}-\d{2} · Status: Accepted · Amends \[0463\]\(0463-[^)]+\.md\)/,
      'line 3 of ADR 0493',
    );
  });

  it('says why: a red test is the red step, and a batch must not set its own standard', () => {
    const text = record();
    says(text, /taste-tests/, 'ADR 0493');
    says(text, /red step/, 'ADR 0493');
    says(text, /against the order/, 'ADR 0493');
    says(text, /ADR or design page the batch/, 'ADR 0493');
  });

  it('leaves the older records alone: ADR 0463 still carries its own status line (regression test)', () => {
    const folder = join(docs, 'adr');
    const [name] = readdirSync(folder).filter((file) => /^0463-.+\.md$/.test(file));
    assert.ok(name !== undefined, 'docs/adr has no record 0463');
    const status = readFileSync(join(folder, name), 'utf8').split('\n')[2] ?? '';
    says(status, /^Date: 2026-11-28 · Status: Accepted · Amends \[0366\]/, 'line 3 of ADR 0463');
    assert.ok(!status.includes('0493'), 'line 3 of ADR 0463 names 0493');
  });
});
