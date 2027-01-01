// What the Barkeeper's brewer file and the docs say of tickets and milestones. Pure: it reads the
// repository's Markdown, no process starts.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const root = join(import.meta.dirname, '..', '..');
const read = (...path: string[]) => readFileSync(join(root, ...path), 'utf8');

/** Paragraphs and list items: what one claim of a page is written in. */
const blocks = (text: string) => text.split(/\n\s*\n|\n(?=- )/);
const says = (text: string, words: readonly RegExp[]): boolean =>
  blocks(text).some((block) => words.every((word) => word.test(block)));

describe("the Barkeeper's brewer file on tickets", () => {
  const rules: readonly [string, readonly RegExp[]][] = [
    [
      'to read a ticket before changing it',
      [/foedrum ticket read/, /\bbefore\b/i, /chang|rewrit/i],
    ],
    [
      'to tell the engineer when a milestone change would order the ticket',
      [/milestone/i, /would order/i, /engineer/i],
    ],
    [
      'to propose a ticket for what goes wrong and name the pull request it came from',
      [/propose/i, /ticket/i, /pull request/i, /--missed-in/],
    ],
    [
      "that work only Foedrum's own development needs is not the Barkeeper's",
      [/Foedrum['’]s own development/i, /\bnot\b/i],
    ],
  ];

  for (const [what, words] of rules) {
    it(`the brewer file says ${what}`, () => {
      assert.ok(says(read('defaults', 'brewers', 'barkeeper.md'), words));
    });
  }
});

describe('the pages of the ticket commands', () => {
  it('commands.md names every ticket command, milestone close and --missed-in', () => {
    const page = read('docs', 'design', 'humans', 'commands.md');
    const missing = [
      'foedrum ticket read',
      'foedrum ticket list',
      'foedrum ticket rewrite',
      'foedrum ticket size',
      'foedrum ticket milestone',
      'foedrum milestone close',
      '--missed-in',
    ].filter((name) => !page.includes(name));
    assert.deepEqual(missing, []);
  });

  for (const path of [
    ['docs', 'design', 'humans', 'barkeeper.md'],
    ['docs', 'design', 'engine', 'events.md'],
    ['docs', 'design', 'security.md'],
    ['docs', 'trust-boundaries.md'],
  ]) {
    it(`${path.at(-1)} says what the ticket commands do`, () => {
      assert.match(read(...path), /foedrum ticket\b/);
    });
  }

  it('one ADR numbered 1211g, titled with its number, records the ticket commands', () => {
    const found = readdirSync(join(root, 'docs', 'adr')).filter((name) =>
      name.startsWith('1211g-'),
    );
    assert.equal(found.length, 1, `docs/adr/ holds ${found.length} records numbered 1211g`);
    const text = read('docs', 'adr', found[0] ?? '');
    assert.match(text.split('\n')[0] ?? '', /^# 1211g\. \S/);
    assert.match(text, /foedrum ticket\b/);
  });
});
