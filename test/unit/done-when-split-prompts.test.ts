// A `doneWhen` that does not fit its line splits its sub-order: what else must hold so the
// plan lenses do not send that split back.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS } from '../../src/engine/brewery-files.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { MAX_PLAN_LINE } from '../../src/schemas/plan.ts';
import { readDoc } from '../../src/schemas/read.ts';

const defaultFile = (...path: string[]): string =>
  readFileSync(join(FOEDRUM_DEFAULTS, ...path), 'utf8');

describe('a split for a done-when that does not fit its line', () => {
  it('is not reported by the sizing lens as cut too fine', () => {
    const bullet =
      defaultFile('lenses', 'plan', 'sizing.md')
        .split('\n')
        .find((line) => line.startsWith('- **Cut too fine.**')) ?? assert.fail('no bullet');
    assert.match(
      bullet,
      new RegExp(`\\bno finding\\b[^.]*\\bat most ${MAX_PLAN_LINE} characters\\b`),
    );
  });

  it('raises the Brewmaster prompt’s version above 14, as a change of a default prompt does', () => {
    const read = readDoc(defaultFile('brewers', 'brewmaster.md'), BrewerFrontmatter);
    assert.ok(read.valid, read.valid ? '' : read.reason);
    assert.ok(read.frontmatter.version > 14, `version is ${read.frontmatter.version}`);
  });
});
