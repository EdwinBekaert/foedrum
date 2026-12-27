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
  const sentencesOfPrompt = (): string[] => {
    const file = join(root, 'defaults', 'brewers', 'barkeeper.md');
    assert.ok(existsSync(file), 'defaults/brewers/barkeeper.md is missing');
    return readFileSync(file, 'utf8')
      .split(/\n\s*\n|\n(?=- |#)|(?<=[.!?])\s+/)
      .map((each) => each.replace(/\s+/g, ' '));
  };
  /** The sentences of the prompt, one of which holds each of `words`. */
  const sentence = (...words: RegExp[]): void => {
    assert.ok(
      sentencesOfPrompt().some((each) => words.every((word) => word.test(each))),
      `no sentence with ${words.join(' and ')}`,
    );
  };

  it('says to run with foedrum once a command the engineer asked for that no right covers', () => {
    sentence(/`foedrum once`/, /\basked\b/i, /\bno right\b/i);
  });

  it('names foedrum grant only as the way to stop the prompts', () => {
    const naming = sentencesOfPrompt().filter((each) => each.includes('foedrum grant'));
    assert.notDeepEqual(naming, [], 'no sentence names foedrum grant');
    assert.deepEqual(
      naming.filter((each) => !/\bprompts?\b/i.test(each)),
      [],
    );
  });

  it('says to read the design page or the code before building on a setting, or to say it was not checked', () => {
    sentence(/\bsettings?\b/i, /\bdesign page\b/i, /\bcode\b/i, /\bnot checked\b/i);
  });

  it('says that code goes to the Nipper', () => {
    sentence(/\bcode\b/i, /\bNipper\b/);
  });

  it('says to ask the engineer one question at a time, in every conversation', () => {
    sentence(/\bone question at a time\b/i, /\b(every|each|any) conversation\b/i);
  });

  const brewer = ['defaults', 'brewers', 'barkeeper.md'];

  it('says to look things up in the shipped docs and never to read them all', () => {
    says(brewer, [/\bshipped\b/i, /\blook\b/i, /\bnever\b/i, /\ball\b/i]);
  });

  it('says to keep a note with foedrum note as a point comes up', () => {
    says(brewer, [/\bfoedrum note\b/, /\bcomes? up\b/i]);
  });

  it('says to read a decision record on GitHub when asked why', () => {
    says(brewer, [/\bdecision records?\b|\bADRs?\b/i, /\bGitHub\b/, /\bwhy\b/i]);
  });

  it('says to run foedrum note, status and decisions again after a compaction', () => {
    says(brewer, [/\bcompact/i, /\bfoedrum note\b/, /\bstatus\b/, /\bdecisions\b/, /\bagain\b/i]);
  });

  it('says to rest on nothing in the summary of a compaction', () => {
    says(brewer, [/\bcompact/i, /\brest\b|\brely\b/i, /\bnothing\b/i, /\bsummary\b/i]);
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

  const own = ['docs', 'design', 'humans', 'barkeeper.md'];
  const security = ['docs', 'design', 'security.md'];
  const glossary = ['docs', 'glossary.md'];

  it("the session's page describes the notes, the start text and the shipped docs", () => {
    says(own, [/\bfoedrum note\b/]);
    says(own, [/\bstart text\b/i]);
    says(own, [/\bshipped\b/i, /\bdocs\b/i]);
  });

  it('commands.md describes foedrum note and the newest 30 it prints', () => {
    says(
      ['docs', 'design', 'humans', 'commands.md'],
      [/\bfoedrum note\b/, /Barkeeper/, /\bnewest 30\b/i],
    );
  });

  it('events.md has a row for a note', () => {
    const rows = read('docs', 'design', 'engine', 'events.md').split('\n');
    assert.ok(
      rows.some((line) => line.startsWith('| `barkeeper.noted` |')),
      'events.md has no row for barkeeper.noted',
    );
  });

  it('delivery.md names the docs the package holds', () => {
    says(
      ['docs', 'design', 'delivery.md'],
      [/`files`/, /docs\/design/, /glossary/, /architecture/],
    );
  });

  it('security.md says where a note goes and describes the shipped docs', () => {
    says(security, [/\bfoedrum note\b/, /state branch/i]);
    says(security, [/\bnotes?\b/i, /\bstart text\b/i]);
    says(security, [/\bshipped\b/i, /\bdocs\b/i]);
  });

  it('the glossary describes the note, the start text and the shipped docs', () => {
    says(glossary, [/\bfoedrum note\b/]);
    says(glossary, [/\bstart text\b/i]);
    says(glossary, [/\bshipped docs\b/i]);
  });

  it('one ADR numbered 1211b, titled with its number, records the memory', () => {
    const found = readdirSync(join(root, 'docs', 'adr')).filter((name) =>
      name.startsWith('1211b-'),
    );
    assert.equal(found.length, 1, `docs/adr/ holds ${found.length} records numbered 1211b`);
    const text = read('docs', 'adr', found[0] ?? '');
    assert.match(text.split('\n')[0] ?? '', /^# 1211b\. \S/);
    for (const word of [/\bfoedrum note\b/, /\bstart text\b/i, /\bshipped\b/i]) {
      assert.match(text, word);
    }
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
