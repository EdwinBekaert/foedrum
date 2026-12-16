// The docs that describe the Lab tech (ADR 1879): the defaults page names its brewer file and its
// browser, the testing page says M5 and not M6, the layout page names the proof branch, and a new
// ADR records the decision. Pure: it reads the repository's Markdown, no process starts.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const root = join(import.meta.dirname, '..', '..');
const read = (...path: string[]) => readFileSync(join(root, ...path), 'utf8');

describe('the design pages of the Lab tech (ADR 1879)', () => {
  const defaults = () => read('docs', 'design', 'recipes', 'defaults.md');

  it('keeps the Lab tech’s row: it verifies a fix in a real environment, standard, larger', () => {
    assert.match(
      defaults(),
      /^\| Lab tech \| Verifies a fix in a real environment \| standard \(sonnet\) \| larger \(high\) \|$/m,
    );
  });

  it('names the Lab tech’s brewer file and agent-browser', () => {
    const text = defaults();
    assert.ok(text.includes('lab-tech.md'), 'the shipped brewers do not list lab-tech.md');
    assert.ok(text.includes('agent-browser'), 'defaults.md does not name agent-browser');
  });

  it('says the proof goes to the `foedrum/proof` branch, a folder per batch, never to main', () => {
    const text = defaults();
    assert.ok(text.includes('foedrum/proof'), 'defaults.md does not name foedrum/proof');
    assert.match(text, /never (?:on|to) `?main`?/);
  });

  it('says the testing page’s browser line is M5, not M6', () => {
    const line = read('docs', 'design', 'testing', 'README.md')
      .split('\n')
      .find((each) => each.includes('Lab tech'));
    assert.ok(line !== undefined, 'the testing page has no line on the Lab tech');
    assert.match(line, /\(M5\)/);
    assert.doesNotMatch(line, /M6/);
  });

  it('names the proof branch beside the other branches Foedrum keeps, in the layout page', () => {
    const lines = read('docs', 'design', 'layout.md').split('\n');
    const branch = lines.find((line) => line.includes('foedrum/proof'));
    assert.ok(branch !== undefined, 'layout.md does not name foedrum/proof');
    assert.match(branch, /batch/);
  });

  it('lists agent-browser’s clean browser among the trust boundaries', () => {
    const text = read('docs', 'trust-boundaries.md');
    assert.ok(text.includes('agent-browser'), 'trust-boundaries.md does not name agent-browser');
    assert.match(text, /no profile|clean browser/i);
  });
});

describe('the ADR of the Lab tech (ADR 1879)', () => {
  const file = () => {
    const found = readdirSync(join(root, 'docs', 'adr')).filter((name) => name.startsWith('1879-'));
    assert.equal(found.length, 1, `docs/adr/ holds ${found.length} records numbered 1879`);
    return found[0] ?? '';
  };
  const text = () => read('docs', 'adr', file());

  it('is the one record numbered 1879, titled with its number', () => {
    assert.match(text().split('\n')[0] ?? '', /^# 1879\. \S/);
  });

  it('has a status line', () => {
    assert.match(text(), /^Date: \d{4}-\d{2}-\d{2} · Status: \w+/m);
  });

  it('records the proof branch, the clean browser, the 60 seconds and the text fallback', () => {
    const adr = text();
    assert.ok(adr.includes('foedrum/proof'), 'no proof branch');
    assert.ok(adr.includes('agent-browser'), 'no agent-browser');
    assert.match(adr, /60 seconds/);
    assert.match(adr, /no profile/i);
    assert.match(adr, /text/i);
  });

  it('says what an existing Brewery must do by hand, or that it need do nothing', () => {
    assert.match(text(), /^- \*\*An existing Brewery:\*\*/m);
  });
});
