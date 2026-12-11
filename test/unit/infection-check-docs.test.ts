// The docs that describe the infection check: a claimed bug report is claimed as any issue is,
// routed by the Innkeeper and brewed by a recipe of its own, so "triage source" and the triage that
// only wrote orders leave the design pages and the glossary, and a new ADR records the change.
// Pure: it reads the repository's Markdown, no process starts.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const root = join(import.meta.dirname, '..', '..');
const read = (...path: string[]) => readFileSync(join(root, ...path), 'utf8');

describe('the design pages of the infection check', () => {
  const triage = () => read('docs', 'design', 'intake', 'triage.md');

  it('keeps no triage source in the glossary, the intake pages or defaults.md', () => {
    for (const path of [
      ['docs', 'glossary.md'],
      ['docs', 'design', 'intake', 'README.md'],
      ['docs', 'design', 'intake', 'triage.md'],
      ['docs', 'design', 'recipes', 'defaults.md'],
    ]) {
      assert.doesNotMatch(read(...path), /triage sources?/i, path.join('/'));
    }
  });

  it('says a claimed bug report is assigned and labelled as any issue is, never that triage assigns nothing', () => {
    const text = triage();
    assert.match(text, /claim/i);
    assert.match(text, /assign/i);
    assert.match(text, /label/i);
    assert.doesNotMatch(text, /never fixes, assigns, labels or closes/);
  });

  it('says the Innkeeper routes it, recipe:infection-check forces it, and the sanitize check comes first', () => {
    const text = triage();
    assert.match(text, /Innkeeper/);
    assert.ok(text.includes('recipe:infection-check'), text);
    assert.match(text, /sanitize/i);
  });

  it('names the recipe steps and its two stops', () => {
    const text = triage();
    for (const step of ['validate', 'triage']) assert.ok(text.includes(`\`${step}\``), step);
    assert.match(text, /verdict/);
    assert.match(text, /\bclose\b/);
    assert.match(text, /pull request/);
  });

  it("no longer says the Infection check's findings are Brewery orders", () => {
    assert.doesNotMatch(
      read('docs', 'design', 'recipes', 'defaults.md'),
      /findings as Brewery orders/,
    );
  });
});

describe('the decision record of the infection check', () => {
  const adrs = readdirSync(join(root, 'docs', 'adr')).filter((name) => name.endsWith('.md'));
  const statusOf = (name: string) =>
    read('docs', 'adr', name)
      .split('\n')
      .find((line) => line.startsWith('Date: '));

  it('is a new ADR whose status line amends ADR 0013 and ADR 0043 and is accepted', () => {
    const amending = adrs.filter((name) => {
      const status = statusOf(name) ?? '';
      return (
        /Amends/.test(status) &&
        status.includes('(0013-') &&
        status.includes('(0043-') &&
        /infection/i.test(read('docs', 'adr', name))
      );
    });
    assert.ok(amending.length > 0, 'no ADR on the infection check amends 0013 and 0043');
    for (const name of amending) assert.match(statusOf(name) ?? '', /Status: Accepted/, name);
  });
});
