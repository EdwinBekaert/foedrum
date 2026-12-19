// What the planner and the plan lenses are told about `.claude/`: no brewer may change a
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

describe('the Brewmaster’s prompt on what a person’s entry waits on (issue #1940)', () => {
  /** The lines of the prompt that name the `branch` dependency kind. */
  const onBranch = brewmaster.split('\n').filter((line) => line.includes('`branch`'));

  it('tells a person’s entry to name the brewed sub-order it waits on in its dependencies', () => {
    const rule = brewmaster
      .split('\n')
      .find((line) => /person/.test(line) && /dependenc/.test(line) && line.includes('`branch`'));
    assert.ok(rule !== undefined, 'no line tells a person’s entry what to put in dependencies');
    assert.match(rule, /`code`/);
  });

  it('says branch is for the entry that must land in the same pull request as the sub-order it waits on', () => {
    assert.ok(onBranch.length > 0, 'no line of the prompt names the branch kind');
    assert.ok(
      onBranch.some((line) => /same pull request/.test(line)),
      onBranch.join('\n'),
    );
  });

  it('says only a person’s entry may use branch', () => {
    assert.ok(
      onBranch.some((line) => /only a person.s entry/i.test(line)),
      onBranch.join('\n'),
    );
  });

  it('keeps the rule that no other sub-order waits for a person’s entry: regression test', () => {
    const rule = naming(brewmaster).find((line) => /for a person/.test(line));
    assert.ok(rule !== undefined);
    assert.match(rule, /[Nn]ever make another sub-order wait for it/);
  });

  it('raises the prompt’s version above 13, as a change of a default prompt does (ADR 0482)', () => {
    const read = readDoc(brewmaster, BrewerFrontmatter);
    assert.ok(read.valid, read.valid ? '' : read.reason);
    assert.ok(read.frontmatter.version > 13, `version is ${read.frontmatter.version}`);
  });
});

describe('the plan lenses on a change under .claude/ (#1266)', () => {
  it('tell at least one lens to report a brewed sub-order that touches .claude/', () => {
    const told = lenses.filter(({ text }) => naming(text).some((line) => /person/.test(line)));
    assert.ok(told.length > 0, 'no plan lens names .claude/ as a person’s change');
  });
});
