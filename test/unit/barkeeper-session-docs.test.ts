// The Barkeeper's brewer file, its plugin skill, and the pages that describe its session and the
// session's limits. Pure: it reads the repository's Markdown, no process starts.

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const root = join(import.meta.dirname, '..', '..');
const read = (...path: string[]) => readFileSync(join(root, ...path), 'utf8');

/** Paragraphs, list items and table rows: what one claim of a page is written in. */
const blocks = (text: string) => text.split(/\n\s*\n|\n(?=- |\|)/);

/** Whether one block of the page at `path` holds each of `words`. */
const says = (path: readonly string[], words: readonly RegExp[]): void => {
  assert.ok(
    blocks(read(...path)).some((block) => words.every((word) => word.test(block))),
    `${path.join('/')} has no block with ${words.join(' and ')}`,
  );
};

describe("the Barkeeper's brewer file", () => {
  /** The sentences of the prompt, one of which holds each of `words`. */
  const sentence = (...words: RegExp[]): void => {
    const file = join(root, 'defaults', 'brewers', 'barkeeper.md');
    assert.ok(existsSync(file), 'defaults/brewers/barkeeper.md is missing');
    const sentences = readFileSync(file, 'utf8').split(/\n\s*\n|\n(?=- |#)|(?<=[.!?])\s+/);
    assert.ok(
      sentences.some((each) => words.every((word) => word.test(each.replace(/\s+/g, ' ')))),
      `no sentence with ${words.join(' and ')}`,
    );
  };

  it('says that code goes to the Nipper', () => {
    sentence(/\bcode\b/i, /\bNipper\b/);
  });

  it('says to ask the engineer one question at a time, in every conversation', () => {
    sentence(/\bone question at a time\b/i, /\b(every|each|any) conversation\b/i);
  });
});

describe('the plugin skill /foedrum:barkeeper', () => {
  it('opens the session in a new window', () => {
    const file = join(root, 'plugin', 'skills', 'barkeeper', 'SKILL.md');
    assert.ok(existsSync(file), 'plugin/skills/barkeeper/SKILL.md is missing');
    assert.match(readFileSync(file, 'utf8'), /`foedrum barkeeper --new-window --via plugin`/);
  });
});

describe("the pages of the Barkeeper's session", () => {
  it('a page of its own under docs/design/humans, linked from the map, says what it runs and reads', () => {
    const humans = join('docs', 'design', 'humans');
    const own = readdirSync(join(root, humans))
      .filter((name) => !['commands.md', 'plugin.md', 'README.md'].includes(name))
      .filter((name) => {
        const page = read(humans, name);
        return [/foedrum barkeeper\b/, /\bhook\b/i, /\bcheckouts?\b/i].every((word) =>
          word.test(page),
        );
      });
    assert.notDeepEqual(own, [], 'no page describes the session');
    const map = read('docs', 'architecture.md');
    assert.ok(
      own.some((name) => map.includes(`design/humans/${name}`)),
      `docs/architecture.md links none of ${own.join(', ')}`,
    );
  });

  it('plugin.md says the skill opens the session in a new window', () => {
    says(
      ['docs', 'design', 'humans', 'plugin.md'],
      [/`(\/foedrum:)?barkeeper`/, /\bsession\b/i, /new window/i],
    );
  });

  it('commands.md says the bare foedrum barkeeper opens the session', () => {
    says(['docs', 'design', 'humans', 'commands.md'], [/`foedrum barkeeper`/, /\bsession\b/i]);
  });

  it("security.md says the hook holds the session's shell to foedrum", () => {
    says(['docs', 'design', 'security.md'], [/Barkeeper/, /\bhook\b/i, /\bshell\b/i, /foedrum/]);
  });

  it('security.md says what a read outside the Brewery and the checkouts does', () => {
    says(
      ['docs', 'design', 'security.md'],
      [/\bread/i, /\boutside\b/i, /\bcheckouts?\b/i, /\b(asks?|refused)\b/i],
    );
  });

  it('configuration.md describes the barkeeper key', () => {
    says(
      ['docs', 'design', 'recipes', 'configuration.md'],
      [/`barkeeper`/, /\bagent\b/, /\bmodel\b/, /\beffort\b/],
    );
  });

  it("trust-boundaries.md names the hook of the Barkeeper's session", () => {
    says(['docs', 'trust-boundaries.md'], [/Barkeeper/, /\bhook\b/i]);
  });

  it("the glossary says the Barkeeper's session reads checkouts", () => {
    says(['docs', 'glossary.md'], [/Barkeeper/, /\bsession\b/i, /\bcheckouts?\b/i]);
  });

  it('one ADR numbered 1211a, titled with its number, records why', () => {
    const found = readdirSync(join(root, 'docs', 'adr')).filter((name) =>
      name.startsWith('1211a-'),
    );
    assert.equal(found.length, 1, `docs/adr/ holds ${found.length} records numbered 1211a`);
    const text = read('docs', 'adr', found[0] ?? '');
    assert.match(text.split('\n')[0] ?? '', /^# 1211a\. \S/);
    for (const word of [/Barkeeper/, /\bsession\b/i, /\bhook\b/i]) assert.match(text, word);
  });
});
