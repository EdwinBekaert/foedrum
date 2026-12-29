// The design pages and the committed event schema of the question about a repository's broken
// files. Pure: it reads the repository's files, no process starts.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const root = join(import.meta.dirname, '..', '..');
const read = (...path: string[]) => readFileSync(join(root, 'docs', 'design', ...path), 'utf8');

describe("the docs and schema of the question about a repository's broken files", () => {
  it('holds the stop in the committed event schema', () => {
    assert.match(readFileSync(join(root, 'schemas', 'event.json'), 'utf8'), /"broken_project"/);
  });

  for (const page of ['event-store.md', 'invariants.md']) {
    it(`describes the stop on ${page}`, () => {
      assert.match(read('engine', page), /broken_project/);
    });
  }

  it('gives the three answers of the stop on the commands page', () => {
    const about = read('humans', 'commands.md')
      .split(/\n\s*\n/)
      .filter((text) => /broken_project|broken file/i.test(text))
      .join('\n\n');

    for (const word of ['again', 'replace', 'cancel']) {
      assert.match(about, new RegExp(`\\b${word}\\b`));
    }
  });

  it('says in the foedrum once section that it may pick another version', () => {
    const section = read('humans', 'commands.md').split(/^#+ .*foedrum once.*$/m)[1] ?? '';

    assert.match(section.split(/^## /m)[0] ?? '', /another version/i);
  });

  it('says on the security page that picking another version stays with the engineer, but for foedrum once', () => {
    const paragraphs = read('security.md').split(/\n\s*\n/);
    const about = paragraphs.filter((text) => /another version/i.test(text)).join('\n\n');

    assert.match(about, /engineer/i);
    assert.match(about, /foedrum once/);
  });
});
