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

  it('says the Innkeeper routes it and recipe:infection-check forces it', () => {
    const text = triage();
    assert.match(text, /Innkeeper/);
    assert.ok(text.includes('recipe:infection-check'), text);
  });

  it('words the sanitize check as future work of issues #1727 and #1729, with no tasting-room path', () => {
    const text = triage();
    assert.match(text, /sanitiz/i);
    assert.match(text, /future work/i);
    assert.ok(text.includes('#1727'), text);
    assert.ok(text.includes('#1729'), text);
    assert.doesNotMatch(text, /tasting-room/);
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

  it('names issues #1727 and #1729 for the sanitize check, never a tasting-room path', () => {
    const name = adrs.find((file) => file.startsWith('1732-')) ?? assert.fail('no ADR 1732');
    const text = read('docs', 'adr', name);
    assert.match(text, /future work/i);
    assert.ok(text.includes('#1727'), text);
    assert.ok(text.includes('#1729'), text);
    assert.doesNotMatch(text, /tasting-room/);
  });
});

describe('the roadmap pages and the architecture index after the infection check', () => {
  const rowOf = (text: string, start: string) =>
    text.split('\n').find((line) => line.startsWith(start)) ?? assert.fail(`no row ${start}`);

  it('says a claimed bug report is brewed to a pull request or stops with a verdict, not that it becomes a Brewery order', () => {
    const rows = [
      rowOf(read('ROADMAP.md'), '| **M5'),
      rowOf(read('docs', 'milestones', 'README.md'), '| M5'),
    ];
    for (const row of rows) {
      assert.doesNotMatch(row, /bug reports become Brewery orders/i, row);
      assert.match(row, /pull request/, row);
      assert.match(row, /verdict/, row);
    }
  });

  it('no longer titles the §3.3 row or links the triage page as triage of issues', () => {
    const text = read('docs', 'architecture.md');
    assert.ok(text.includes('design/intake/triage.md'), 'the page is still linked');
    assert.ok(
      !text.includes('Target-repository issues, triage'),
      'the §3.3 title still says triage',
    );
    assert.ok(
      !text.includes('[triage](design/intake/triage.md)'),
      'the link text still says triage',
    );
  });
});
