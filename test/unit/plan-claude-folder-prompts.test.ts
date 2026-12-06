// What the planner and the plan lenses are told about `.claude/` (ADR 1266): no brewer may change a
// file there, so a change under it is the plan's own entry for a person, never a brewed sub-order.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS } from '../../src/engine/brewery-files.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { readDoc } from '../../src/schemas/read.ts';

const brewmaster = readFileSync(join(FOEDRUM_DEFAULTS, 'brewers', 'brewmaster.md'), 'utf8');
const lensFolder = join(FOEDRUM_DEFAULTS, 'lenses', 'plan');
const lenses = readdirSync(lensFolder)
  .filter((name) => name.endsWith('.md'))
  .map((name) => ({ name, text: readFileSync(join(lensFolder, name), 'utf8') }));

/** The lines of `text` that name the `.claude/` folder. */
const naming = (text: string): string[] =>
  text.split('\n').filter((line) => line.includes('`.claude/`'));

describe('the Brewmaster’s prompt on a change under .claude/ (#1266)', () => {
  it('says a change under .claude/ is its own entry for a person, which no brewer builds', () => {
    const rule = naming(brewmaster).find((line) => /for a person/.test(line));
    assert.ok(rule !== undefined, 'no line of the prompt names .claude/ as a change for a person');
    assert.match(rule, /its own (sub-order|entry)/);
    assert.match(rule, /no brewer/);
  });

  it('raises the prompt’s version above 11, as a change of a default prompt does (ADR 0482)', () => {
    const read = readDoc(brewmaster, BrewerFrontmatter);
    assert.ok(read.valid, read.valid ? '' : read.reason);
    assert.ok(read.frontmatter.version > 11, `version is ${read.frontmatter.version}`);
  });
});

describe('the plan lenses on a change under .claude/ (#1266)', () => {
  it('tell at least one lens to report a brewed sub-order that touches .claude/', () => {
    const told = lenses.filter(({ text }) => naming(text).some((line) => /person/.test(line)));
    assert.ok(told.length > 0, 'no plan lens names .claude/ as a person’s change');
  });
});
