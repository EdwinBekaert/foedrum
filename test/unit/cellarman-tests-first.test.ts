// The Cellarman's rules for the code the Gauger's tests do not reach: a failing test of his
// own first, in a test file the batch added, and a run of the testChanged input after his last code
// commit that he fixes before he ends, beside the rule that an older test file's test is a finding
// for the Gauger, and the whole-suite rule.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS } from '../../src/engine/brewery-files.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { readDoc } from '../../src/schemas/read.ts';

const text = readFileSync(join(FOEDRUM_DEFAULTS, 'brewers', 'cellarman.md'), 'utf8');
const lines = text.split('\n');

// The one line of the prompt that matches `phrase`: fails when no line does, or when several do, so
// a rule never reads another's line.
const lineWith = (phrase: RegExp): string => {
  const found = lines.filter((line) => phrase.test(line));
  assert.equal(found.length, 1, `${found.length} lines match ${phrase}`);
  return found[0] ?? '';
};

describe("the Cellarman's own tests for the code the Gauger's tests do not reach (#1396)", () => {
  const rule = (): string => lineWith(/a failing test of your own/);

  it('asks for a failing test of his own before any line or branch the Gauger’s tests do not reach', () => {
    assert.match(rule(), /before any line or branch that the Gauger's tests do not reach/);
  });

  it('names a fallback, an extra branch and a fix round’s new code as such code', () => {
    assert.match(rule(), /a fallback/);
    assert.match(rule(), /an extra branch/);
    assert.match(rule(), /a fix round's new code/);
  });

  it('puts the test in a test file the batch added, and the code after it', () => {
    assert.match(rule(), /in a test file the batch added/);
    assert.match(rule(), /then the code/);
  });

  it('says to leave the line out when he writes no test for it', () => {
    assert.match(rule(), /[Oo]therwise leave the line out/);
  });

  it('raises the prompt’s version above 28, as a change of a default prompt does (ADR 0482)', () => {
    const read = readDoc(text, BrewerFrontmatter);
    assert.ok(read.valid, read.valid ? '' : read.reason);
    assert.ok(read.frontmatter.version > 28, `version is ${read.frontmatter.version}`);
  });
});

describe("the Cellarman's run of the testChanged input before he ends (#1396)", () => {
  const rule = (): string => lineWith(/after your last code commit/);

  it('says to run the {testChanged} input after his last code commit', () => {
    assert.match(rule(), /\{testChanged\}/);
    assert.match(rule(), /run the `\{testChanged\}` input after your last code commit/);
  });

  it('says to fix each untested line it names before he ends', () => {
    assert.match(rule(), /fix each untested line it names before you end/);
  });
});

describe("the Cellarman's tests for survivors in a batch with test-first off (#2287)", () => {
  it('says to put them in a test file the batch added or a new one, never to end blocked for an older file', () => {
    const found = lines.filter((line) => /test-first (is )?off/i.test(line));
    assert.ok(
      found.some((line) =>
        [
          /test file the batch added/i,
          /\bor (in )?a new (one|test file|file)\b/i,
          /belongs in an older/i,
          /\b(do not|never|don't) end blocked\b/i,
        ].every((said) => said.test(line)),
      ),
      `no rule for test-first off says so: ${found.join('\n')}`,
    );
  });
});

describe("the Cellarman's older rules stay as they were (#1396)", () => {
  it('still makes a test that belongs in an older test file a finding for the Gauger', () => {
    const rule = lineWith(/Every changed line runs under a test/);
    assert.match(
      rule,
      /in a test file that existed before the batch, it is a finding for the Gauger/,
    );
  });

  it('still forbids a run of the whole test suite', () => {
    const rule = lineWith(/\*\*Never run the whole test suite\.\*\*/);
    assert.match(rule, /run only the test files that cover the lines you changed/);
  });
});
