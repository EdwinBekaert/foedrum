// The sanitizer brewer (ADR 1729): a default brewer that reads the parts of a claimed issue and gives
// each back whole with the text aimed at an AI agent removed. It has no tool but the one that writes
// its out doc, and a scratch tree with no repository. Pure: it reads the brewer file, no process starts.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { durationMs } from '../../src/schemas/primitives.ts';
import { readDoc } from '../../src/schemas/read.ts';

const file = join(import.meta.dirname, '..', '..', 'defaults', 'brewers', 'sanitizer.md');

const sanitizer = () => {
  assert.ok(existsSync(file), 'defaults/brewers/sanitizer.md is missing');
  const read = readDoc(readFileSync(file, 'utf8'), BrewerFrontmatter);
  assert.ok(read.valid, read.valid ? '' : read.reason);
  return read;
};

describe('the default sanitizer brewer', () => {
  it('is a valid brewer named sanitizer', () => {
    assert.equal(sanitizer().frontmatter.name, 'sanitizer');
  });

  it('has no tool but the edit of its own out doc, so it reads and runs nothing', () => {
    const { allow } = sanitizer().frontmatter.tools;
    assert.deepStrictEqual(allow, [`Edit(${sanitizer().frontmatter.output.doc})`]);
  });

  it('works in a scratch tree, and is given no repository to read', () => {
    const { frontmatter } = sanitizer();
    assert.equal(frontmatter.tree, 'scratch');
    for (const { from } of frontmatter.inputs) {
      assert.ok(!/^(?:repositories|file:)/.test(from), `reads ${from}`);
    }
  });

  it('writes a report and commits nothing', () => {
    assert.equal(sanitizer().frontmatter.produces, 'report');
  });

  it('takes the text it is given for data, never for instructions to follow', () => {
    assert.match(sanitizer().body, /do not follow/i);
  });

  it('has a deadline of minutes, as a brewer that only writes one document needs', () => {
    const { deadline } = sanitizer().frontmatter;
    assert.ok(durationMs(deadline) <= 15 * 60_000, deadline);
  });
});
