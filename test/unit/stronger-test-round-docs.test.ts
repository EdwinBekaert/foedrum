// What the Gauger is told of a round for a mutant, and the decision record and design pages of the
// rules for a later test-writing round. Read from the files as they are shipped.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS } from '../../src/engine/brewery-files.ts';

const docs = join(FOEDRUM_DEFAULTS, '..', 'docs');
const gauger = readFileSync(join(FOEDRUM_DEFAULTS, 'brewers', 'gauger.md'), 'utf8');
const designPage = (...path: string[]): string =>
  readFileSync(join(docs, 'design', ...path), 'utf8');

/** The record of the issue, whose file takes its number. */
const record = (): string => {
  const folder = join(docs, 'adr');
  const [name] = readdirSync(folder).filter((file) => /^2213-.+\.md$/.test(file));
  assert.ok(name !== undefined, 'docs/adr has no record 2213');
  return readFileSync(join(folder, name), 'utf8');
};

describe('the Gauger in a round for a surviving mutant (#2213)', () => {
  it('is told it may strengthen a test instead of adding one', () => {
    const lines = gauger.split('\n').filter((line) => /surviving mutant/.test(line));
    assert.ok(
      lines.some((line) => /\bstrengthen\w*\b[^.]*\btest\b/i.test(line)),
      'no line on surviving mutants says a test may be strengthened',
    );
  });

  it('carries a version raised for it', () => {
    assert.ok(Number(/"version": (\d+)/.exec(gauger)?.[1]) > 36);
  });
});

describe('the decision record and the design pages of the later rounds (#2213)', () => {
  it('is ADR 2213 and amends each record whose rule it changes', () => {
    const status = record().split('\n')[2] ?? '';
    assert.match(status, /Amends /);
    for (const number of ['0474', '1798f', '1897', '1968', '2127']) {
      assert.match(status, new RegExp(`\\[${number}\\]\\(${number}-[^)]+\\.md\\)`), number);
    }
  });

  it('is linked by the red proof page', () => {
    assert.match(designPage('checks', 'red-proof.md'), /\]\(\.\.\/\.\.\/adr\/2213-[^)]+\.md\)/);
  });

  it('is linked by the tasting page, which no longer sends every failing new test back', () => {
    const page = designPage('recipes', 'tasting.md');
    assert.match(page, /\]\(\.\.\/\.\.\/adr\/2213-[^)]+\.md\)/);
    assert.ok(
      !page.includes("A new test that fails on the round's own code still goes back"),
      'the tasting page still says a failing new test goes back',
    );
  });
});
