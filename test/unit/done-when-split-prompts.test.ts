// A sub-order's `doneWhen` is a list of checks with no most unless the recipe sets one: only work
// past the most splits it, and the sizing lens that judges a split says so too.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS } from '../../src/engine/brewery-files.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { readDoc } from '../../src/schemas/read.ts';

const defaultFile = (...path: string[]): string =>
  readFileSync(join(FOEDRUM_DEFAULTS, ...path), 'utf8');

/** The lines of the sizing lens, each a paragraph or a bullet. */
const sizingLines = (): string[] => defaultFile('lenses', 'plan', 'sizing.md').split('\n');

describe("the sizing lens and the checks of a sub-order's done-when (#2031)", () => {
  it('never keeps entries apart for their checks: a doneWhen has no most unless the recipe sets one', () => {
    const many =
      /^- ask for a split because a check is long or because an entry has many checks: a `doneWhen` has no most unless the recipe sets one\b/;
    assert.ok(sizingLines().some((line) => many.test(line)));
  });

  it('reads each check of a doneWhen on its own when it judges an entry too big', () => {
    const bullet =
      sizingLines().find((line) => line.startsWith('- **Too big.**')) ?? assert.fail('no bullet');
    assert.match(bullet, /\bchecks of its `doneWhen`, each read on its own\b/);
  });

  it('never asks for a split because a check is long', () => {
    const long =
      /^- ask for a split because a check is long\b[^.]*\bonly work past the most splits a sub-order\b/;
    assert.ok(sizingLines().some((line) => long.test(line)));
  });
});

describe('the default prompts that write a plan, changed for the list of checks (#2031)', () => {
  it('raises the Brewmaster prompt’s version above 14, as a change of a default prompt does', () => {
    const read = readDoc(defaultFile('brewers', 'brewmaster.md'), BrewerFrontmatter);
    assert.ok(read.valid, read.valid ? '' : read.reason);
    assert.ok(read.frontmatter.version > 14, `version is ${read.frontmatter.version}`);
  });

  it('raises the walk-through prompt’s version above 1, as a change of a default prompt does', () => {
    const read = readDoc(defaultFile('brewers', 'stocktaker-walkthrough.md'), BrewerFrontmatter);
    assert.ok(read.valid, read.valid ? '' : read.reason);
    assert.ok(read.frontmatter.version > 1, `version is ${read.frontmatter.version}`);
  });
});
