// What a Brewery reads about the rule words: the example rules of the design pages are written in
// them, and the decision record shows claude's old word beside each new one, for the lines an
// existing Brewery rewrites.
// Pure: it reads the repository's Markdown, no process starts.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const docs = join(import.meta.dirname, '..', '..', 'docs');
const read = (...path: string[]): string => readFileSync(join(docs, ...path), 'utf8');

const WORD =
  /^(?:read|search|find|edit|write|run|powershell|web-search|web-fetch|helpers)(?:\(.+\))?$/;

/** The rules of each list a page's examples give under `key`, such as `tools` or `allow`. */
const exampleRules = (page: string, keys: readonly string[]): string[] =>
  [...page.matchAll(new RegExp(`"(?:${keys.join('|')})":\\s*\\[([^\\]]*)\\]`, 'g'))].flatMap(
    ([, list = '']) => [...list.matchAll(/"([^"]*)"/g)].map(([, rule = '']) => rule),
  );

describe('the example rules of the design pages', () => {
  for (const [page, keys, shown] of [
    ['brewers.md', ['allow', 'deny'], 'run(git diff*)'],
    ['configuration.md', ['permissionCeiling', 'tools'], 'run(npm run lint)'],
  ] as const) {
    it(`are written in Foedrum's words in ${page}`, () => {
      const rules = exampleRules(read('design', 'recipes', page), keys);
      assert.ok(rules.includes(shown), `${shown} is no example of ${page}: ${rules.join(', ')}`);
      assert.deepEqual(
        rules.filter((rule) => !WORD.test(rule)),
        [],
      );
    });
  }
});

describe("decision record 1600d, the rules in Foedrum's words", () => {
  const record = (): string => {
    const name =
      readdirSync(join(docs, 'adr')).find((file) => file.startsWith('1600d-')) ??
      assert.fail('no docs/adr/1600d-*.md');
    return read('adr', name);
  };

  it('is titled by its id', () => {
    assert.match(record(), /^# 1600d\. \S/);
  });

  it("shows claude's old word and the new one side by side, for each word", () => {
    const lines = record().split('\n');
    for (const [old, word] of [
      ['Read', 'read'],
      ['Grep', 'search'],
      ['Glob', 'find'],
      ['Edit', 'edit'],
      ['Write', 'write'],
      ['Bash', 'run'],
      ['PowerShell', 'powershell'],
      ['Task', 'helpers'],
      ['WebSearch', 'web-search'],
      ['WebFetch', 'web-fetch'],
    ] as const) {
      const alone = (name: string) => new RegExp(`(?<![\\w-])${name}(?![\\w-])`);
      assert.ok(
        lines.some((line) => alone(old).test(line) && alone(word).test(line)),
        `no line shows ${old} beside ${word}`,
      );
    }
  });

  it('names the lines of foedrum.jsonc and of a brewer file to rewrite', () => {
    const text = record();
    for (const line of ['foedrum.jsonc', 'permissionCeiling', 'tools', 'allow', 'deny']) {
      assert.ok(text.includes(line), line);
    }
  });
});
