// The rules against a duplicate test: the Gauger replaces one in the round that writes it, the
// test-design lens flags one in the Gauger's round only, and a planted sample checks the lens. The
// prompts and the patches are read as they ship, never applied.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS } from '../../src/engine/brewery-files.ts';
import { findSecrets } from '../../src/formats/secrets.ts';

const defaultFile = (...path: string[]): string =>
  readFileSync(join(FOEDRUM_DEFAULTS, ...path), 'utf8');
const sample = join(FOEDRUM_DEFAULTS, '..', 'tasting-room', 'lenses', 'planted-duplicate-test');
const patches = readdirSync(sample)
  .filter((name) => name.endsWith('.patch'))
  .sort()
  .map((name) => readFileSync(join(sample, name), 'utf8'));

describe('a duplicate test', () => {
  it('is replaced by the Gauger in the round that writes it', () => {
    const gauger = defaultFile('brewers', 'gauger.md');
    // 34 brought the rules; a later change of the prompt raises it further.
    assert.match(gauger, /"version": (3[4-9]|[4-9]\d)\b/);
    assert.match(gauger, /^- \*\*One behaviour, one test\.\*\*/m);
    assert.match(gauger, /^- \*\*A duplicate goes in the same round\.\*\*/m);
  });

  it('leaves an older test unless the order names it for removal or replacement, and names each one removed in the out doc', () => {
    assert.match(
      defaultFile('brewers', 'gauger.md'),
      /^- \*\*An older test goes only when the order says so\.\*\* No test that was there before the batch is removed, unless the order, or its plan entry, names it for removal or replacement: [^\n]*in your out doc's body name each older test you removed, and why\. Every other older test stays\.$/m,
    );
  });

  it('is named in the out doc of the Gauger that replaced it', () => {
    assert.match(
      defaultFile('brewers', 'gauger.md'),
      /^- \*\*A duplicate goes in the same round\.\*\*.* in your out doc's body name each test you removed or changed this way, and why\./m,
    );
  });

  it('is flagged by the test-design lens only on tests and throwing stubs', () => {
    assert.match(
      defaultFile('lenses', 'diff', 'test-design.md'),
      /^\*\*The same test twice\.\*\* Only when the change is tests and stubs that throw `not implemented` alone\b/m,
    );
  });

  // A Taster sends back only a blocker or a major finding.
  it('is a major finding of the test-design lens', () => {
    assert.match(
      defaultFile('lenses', 'diff', 'test-design.md'),
      /^\*\*The same test twice\.\*\*.* Report one finding, `major` /m,
    );
  });

  it("goes when a finding sends it back to the Microbiologist's proof", () => {
    assert.match(
      defaultFile('brewers', 'microbiologist-reproduce.md'),
      /A finding that names two tests as duplicates asks for one of them to go\b/,
    );
  });
});

describe('the planted duplicate-test sample', () => {
  it('changes only tests and stubs that throw', () => {
    const files = (patches.at(-1) ?? '').split(/^diff --git /m).slice(1);
    const code = files.filter((file) => !file.startsWith('a/test/'));
    assert.ok(code.length > 0 && code.length < files.length, 'the change needs a test and a stub');
    for (const file of code) {
      assert.match(file, /^\+ {2}throw new Error\('not implemented'\);$/m);
      assert.doesNotMatch(file, /^\+.*\breturn\b/m);
    }
  });

  // The commit scan refuses the sha a `git format-patch` header carries.
  it('holds nothing the commit scan reads as a secret', () => {
    assert.equal(patches.length, 2);
    assert.deepEqual(
      patches.flatMap((patch) => findSecrets(patch, () => false)),
      [],
    );
  });
});
