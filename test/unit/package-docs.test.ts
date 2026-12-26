// The docs of the package CI keeps: how a person installs one and goes back, what an installed
// package says of main and cannot do, and the record of the decisions. Pure: it reads the
// repository's Markdown, no process starts.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const root = join(import.meta.dirname, '..', '..');
const read = (...path: string[]): string =>
  readFileSync(join(root, ...path), 'utf8').replaceAll('\r\n', '\n');

/** Whether one text of `texts` holds every one of `words`. */
const assertSays = (texts: readonly string[], ...words: RegExp[]): void => {
  assert.ok(
    texts.some((text) => words.every((word) => word.test(text))),
    `nothing says ${words.join(' and ')}`,
  );
};

/** The lines of a design page: one sentence, list item or table row each. */
const linesOf = (...path: string[]): string[] => read('docs', 'design', ...path).split('\n');

/** The record of the decisions, `docs/adr/2316a-<slug>.md`. */
const record = (): string => {
  const found = readdirSync(join(root, 'docs', 'adr')).filter((name) => name.startsWith('2316a-'));
  assert.equal(found.length, 1, `docs/adr has ${found.length} records 2316a`);
  return read('docs', 'adr', found[0] ?? '');
};

describe('the delivery page and a kept package', () => {
  const page = () => linesOf('delivery.md');

  it('says how to install the newest or a named package, how to go back and how long one is kept', () => {
    assertSays(page(), /npm run install:package(?! -- )/);
    assertSays(page(), /npm run install:package -- /);
    assertSays(page(), /\b(go|goes|going) back\b/i);
    assertSays(page(), /\b90 days\b/);
  });

  it("says to stop serve first, and that init's shim on the PATH can hide the installed foedrum", () => {
    assertSays(page(), /\bstop\b/i, /\bserve\b/, /\b(first|before)\b/i);
    assertSays(page(), /\bshim\b/, /\bPATH\b/, /\b(hide|hides|shadow|shadows)\b/);
  });

  it('says an older package refuses a newer event store, so going back stops at a change of its version', () => {
    assertSays(page(), /\bolder\b/i, /\brefuses\b/, /\bstore\b/);
    assertSays(page(), /\bversion\b/i, /\bstore\b/, /\bback\b/);
  });

  it('says what to do then, and what moving the database aside can lose', () => {
    assertSays(page(), /\binstall\b/i, /\bnewer\b/i, /\bagain\b/i);
    assertSays(page(), /\baside\b/);
    assertSays(page(), /\bstate branch\b/);
    assertSays(page(), /\b(lose|loses|lost)\b/);
  });

  it('lists the proof to do once after the merge', () => {
    const text = read('docs', 'design', 'delivery.md');
    assertSays([text], /two (of the )?(kept )?packages/i, /\bone batch\b/i);
  });

  it('says an installed package cannot do the measuring step of split-batch', () => {
    assertSays(page(), /split-batch/, /measur/i);
  });
});

describe('the pages that say what an installed package says of main', () => {
  it('names it on the commands page, for serve and for status', () => {
    assertSays(linesOf('humans', 'commands.md'), /installed package/i, /behind/, /serve/);
    assertSays(linesOf('humans', 'commands.md'), /status/, /package/i, /\bcount/);
  });

  it('lists the stored count among the state outside the event log', () => {
    const rows = linesOf('engine', 'event-store.md').filter((line) => line.startsWith('- '));
    assertSays(rows, /installed package/i);
  });

  it("gives the installed package's line on the states page", () => {
    assertSays(linesOf('humans', 'states.md'), /installed package/i, /behind/);
  });

  it('names the job that keeps the package among what a push to main runs', () => {
    const page = read('docs', 'design', 'testing', 'README.md');
    const push = /^- \*\*A push to `main`\*\*.*\n(?: {2}.*\n)*/m.exec(page)?.[0] ?? '';
    assertSays(push.split('\n'), /\b(keeps|kept)\b/i, /package/);
  });
});

describe('the record of the kept package', () => {
  it('is titled 2316a and amends the records 1376 and 0377', () => {
    const text = record();
    assert.match(text, /^# 2316a\. \S/);
    const status = text.split('\n').find((line) => line.includes('Amends')) ?? '';
    assert.match(status, /\[1376\]/);
    assert.match(status, /\[0377\]/);
  });

  it('says an older package refuses a newer event store, and an existing Brewery need change nothing', () => {
    const text = record();
    assertSays([text], /\bolder\b/i, /\brefuses\b/, /event store/i);
    assertSays(text.split('\n'), /existing Brewery/i, /nothing/);
  });
});
