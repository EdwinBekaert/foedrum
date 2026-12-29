// The docs and committed schemas of a repository's own files counting: the configuration page says
// how to turn them off and what that means for a Brewery, the pages of the event store and the
// invariants name the new recorded state, and the JSON schemas hold the new fields. Pure: it reads
// the repository's files, no process starts.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const root = join(import.meta.dirname, '..', '..');
const read = (...path: string[]) => readFileSync(join(root, 'docs', 'design', ...path), 'utf8');
const schema = (name: string) => readFileSync(join(root, 'schemas', name), 'utf8');

describe("the docs and schemas of a repository's own files", () => {
  it('holds the switch and what a choice records of them in the committed schemas', () => {
    assert.match(schema('foedrum.json'), /"projectFiles"/);
    assert.match(schema('event.json'), /"projectFiles"/);
  });

  it('says on the configuration page how to turn them off, and what that means for a Brewery', () => {
    const page = read('recipes', 'configuration.md');
    const paragraphs = page.split(/\n\s*\n/);
    const about = paragraphs.filter((text) => text.includes('projectFiles')).join('\n\n');

    assert.match(about, /`projectFiles`/);
    assert.match(about, /false/);
    assert.match(about, /\.foedrum/);
    // The step an existing Brewery takes, in one sentence: the page holds a sentence to a line.
    const steps = page
      .split('\n')
      .filter((line) => /existing Brewery/i.test(line) && line.includes('projectFiles'));
    assert.match(steps.join('\n'), /false/);
  });

  it('lists on the event-store page what a choice of a recipe records of them', () => {
    const text = read('engine', 'event-store.md');

    assert.match(text, /`projectFiles`/);
    assert.match(text, /`origin`/);
  });

  it('lists on the invariants page the recorded state of them', () => {
    assert.match(read('engine', 'invariants.md'), /`projectFiles`/);
  });
});
