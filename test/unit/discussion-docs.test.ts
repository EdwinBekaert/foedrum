// The instructions of a discussion, what the Barkeeper's brewer file says of suggesting one, and
// the docs that describe it. Pure: it reads the repository's Markdown, no process starts.

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const root = join(import.meta.dirname, '..', '..');

const read = (...path: string[]): string => {
  const file = join(root, ...path);
  assert.ok(existsSync(file), `${path.join('/')} is missing`);
  return readFileSync(file, 'utf8');
};

/** Paragraphs and list items: what one claim of a page is written in. */
const blocks = (text: string) => text.split(/\n\s*\n|\n(?=- |#)/);

const says = (path: readonly string[], words: readonly RegExp[]): void => {
  const found = blocks(read(...path)).some((block) => words.every((word) => word.test(block)));
  assert.ok(found, `${path.join('/')} has no block with ${words.join(' and ')}`);
};

const instructions = ['defaults', 'brewers', 'barkeeper-discussion.md'];
const barkeeper = ['defaults', 'brewers', 'barkeeper.md'];

describe("the discussion's instructions", () => {
  const rules: readonly (readonly [string, RegExp[]])[] = [
    ['to check what the choice depends on', [/\bcheck\b/i, /\bdepends? on\b/i]],
    ['to explain in plain words', [/\bexplain/i, /\bplain\b/i]],
    ['to give options with one recommendation', [/\boptions?\b/i, /\bone\b/i, /recommend/i]],
    ['to ask one question at a time', [/\bone question at a time\b/i]],
    ['to rewrite only once it is agreed what to build', [/rewrite/i, /\bagreed\b/i, /\bonly\b/i]],
    ['to write why as a comment, also halfway', [/comment/i, /\bwhy\b/i, /halfway/i]],
    ['to suggest an order on pilot-batch for a longer study', [/pilot-batch/, /question/i]],
    ['to say what it could not try and not guess', [/could not\b/i, /\bguess/i]],
  ];
  for (const [what, words] of rules) {
    it(`say ${what}`, () => says(instructions, words));
  }

  it('show how a text is typed', () => {
    const text = read(...instructions);
    for (const shown of [/single quotes/i, /\\n/, /\\\\/, /'\\''/]) assert.match(text, shown);
  });
});

describe("the Barkeeper's brewer file and a talk", () => {
  const rules: readonly (readonly [string, RegExp[]])[] = [
    ['names the moment of an order stopped over an open choice', [/foedrum discuss/, /stopped/i]],
    ['names the moment of a design question', [/foedrum discuss|\btalk\b/i, /design question/i]],
    ['names the moment other tickets wait for one', [/discuss first/, /\bwait/i]],
    ['names the moment nothing else waits', [/discuss first|talk/i, /nothing else/i, /\bwait/i]],
    [
      'suggests one ticket at a time, in one line with why',
      [/one ticket at a time/i, /one line/i, /\bwhy\b/i],
    ],
    ['never opens a talk itself', [/\bnever\b/i, /\bopens?\b/i, /discuss|talk/i]],
    [
      'suggests none while a question is open',
      [/discuss|talk/i, /question/i, /\bopen\b/i, /\bno(ne|t)?\b/i],
    ],
    ['runs foedrum not-now on a not now', [/foedrum not-now/, /not now/i]],
    ['prints the not nows again after compaction', [/foedrum not-now/, /compacted/i]],
  ];
  for (const [what, words] of rules) {
    it(what, () => says(barkeeper, words));
  }
});

describe('the pages of a discussion', () => {
  it('the Barkeeper’s design page names foedrum discuss', () => {
    says(['docs', 'design', 'humans', 'barkeeper.md'], [/foedrum discuss\b/]);
  });

  it('commands.md names discuss, the four talk commands and not-now', () => {
    const page = read('docs', 'design', 'humans', 'commands.md');
    for (const said of [
      'foedrum discuss',
      'foedrum talk read',
      'foedrum talk comment',
      'foedrum talk rewrite',
      'foedrum talk done',
      'foedrum not-now',
    ]) {
      assert.ok(page.includes(said), `commands.md does not say ${said}`);
    }
  });

  it('security.md says what a discussion may read, reach and post', () => {
    says(['docs', 'design', 'security.md'], [/discussion|foedrum discuss/i, /\bweb\b/i]);
  });

  it('plugin.md names the skill', () => {
    assert.match(read('docs', 'design', 'humans', 'plugin.md'), /\/foedrum:discuss\b/);
  });

  it('one ADR numbered 1211f, titled with its number, records the discussion', () => {
    const found = readdirSync(join(root, 'docs', 'adr')).filter((name) =>
      name.startsWith('1211f-'),
    );
    assert.equal(found.length, 1, `docs/adr/ holds ${found.length} records numbered 1211f`);
    const text = read('docs', 'adr', found[0] ?? '');
    assert.match(text.split('\n')[0] ?? '', /^# 1211f\. \S/);
    assert.match(text, /foedrum discuss/);
  });
});
