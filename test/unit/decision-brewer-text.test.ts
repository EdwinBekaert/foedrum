// What the shipped brewer files tell a brewer about a person's decisions and about the docs: a
// dismissal that rests on a decision names it by its number on the decisions list; a Taster takes a
// dismissal that names a decision on the list as settled; the Cellarman and the nipper leave the docs
// to the docs step, whose own findings block takes each finding about a doc as its own. Each changed
// file's `version` goes up, which is how a Brewery that kept its own copy sees the file changed.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { shippedBrewer } from '../helpers/shipped-brewer.ts';

/** The version each file had before this change. */
const BEFORE = {
  cellarman: 41,
  'finer-polish': 6,
  scrivener: 2,
  'scrivener-docs': 1,
  nipper: 3,
  taster: 20,
} as const;

describe('the brewers that dismiss a finding', () => {
  for (const name of ['cellarman', 'finer-polish', 'scrivener', 'scrivener-docs', 'nipper']) {
    it(`${name} names the decision a dismissal rests on by its number and quotes it`, () => {
      const { instructions } = shippedBrewer(name);
      const text = instructions.replace(/\s+/g, ' ');
      assert.match(text, /\bDecision \d+\b/, name);
      assert.match(text, /\bquotes? what it says\b/, name);
    });
  }

  it('taster takes a dismissal that names a decision on the list as settled', () => {
    const text = shippedBrewer('taster').instructions.replace(/\s+/g, ' ');
    assert.match(text, /\bDecision \d+\b/);
    assert.match(text, /\bsettled\b/);
    assert.match(text, /\bnewer\b/);
  });
});

describe('the brewers that leave the docs to the docs step', () => {
  for (const name of ['cellarman', 'nipper']) {
    it(`${name} writes no decision record, design page or README: Leave the docs`, () => {
      const text = shippedBrewer(name).instructions.replace(/\s+/g, ' ');
      assert.match(text, /\*\*Leave the docs\.\*\*/, name);
      assert.match(text, /docs step/, name);
    });
  }

  for (const name of ['cellarman', 'nipper']) {
    it(`${name} writes the doc line the order itself asks for`, () => {
      const text = shippedBrewer(name).instructions;
      const rule = text.split('\n').find((line) => line.includes('**Leave the docs.**')) ?? '';
      const owned = rule.split(/(?<=\.)\s+/).find((sentence) => /\byours\b/.test(sentence)) ?? '';
      for (const part of [/README/, /design page/, /decision record/, /\border\b.*\basks\b/]) {
        assert.match(owned, part, rule);
      }
    });
  }

  it('has a new ADR 2194 that amends 2107 and says what to change by hand in a copy of either file', () => {
    const folder = join(import.meta.dirname, '..', '..', 'docs', 'adr');
    const amending = readdirSync(folder)
      .filter((file) => file.startsWith('2194'))
      .map((file) => readFileSync(join(folder, file), 'utf8'))
      .filter((text) => /· Status: .*Amends .*\[2107\]\(2107-[^)]+\.md\)/.test(text));
    assert.equal(amending.length, 1, 'no one docs/adr/2194*.md amends 2107');
    for (const part of [/by hand/i, /nipper\.md/, /cellarman\.md/]) {
      assert.match(amending[0] ?? '', part);
    }
  });

  it('scrivener-docs answers each finding about a doc with a disposition, as the scrivener does', () => {
    const text = shippedBrewer('scrivener-docs').instructions.replace(/\s+/g, ' ');
    assert.match(text, /\bdispositions\b/);
    assert.match(text, /"fixed"/);
    assert.match(text, /"dismissed"/);
    assert.match(text, /"pre-existing"/);
  });
});

describe('the version of each brewer file that takes the doc line the order asks for (#2194)', () => {
  for (const [name, before] of [
    ['cellarman', 42],
    ['nipper', 4],
  ] as const) {
    it(`${name} is past version ${before}`, () => {
      const { version } = shippedBrewer(name).brewer;
      assert.ok(version > before, `${version}`);
    });
  }
});

describe('the version of each changed brewer file', () => {
  for (const [name, before] of Object.entries(BEFORE)) {
    it(`${name} is past version ${before}`, () => {
      assert.ok(
        shippedBrewer(name).brewer.version > before,
        `${shippedBrewer(name).brewer.version}`,
      );
    });
  }
});
