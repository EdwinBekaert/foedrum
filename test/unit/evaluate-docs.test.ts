// The docs and the decision record of the stop of a mixed change (#1896): the pages that own the
// recipes' defaults and the intake's limits say it, and a new ADR amends the record of split-batch.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const docs = join(import.meta.dirname, '..', '..', 'docs');
const read = (...path: string[]) => readFileSync(join(docs, ...path), 'utf8');

describe('the stop of a mixed change in the docs (#1896)', () => {
  it('is in the default recipes page: a change of text and code stops with evaluate, and the order may wait', () => {
    const text = read('design', 'recipes', 'defaults.md');
    // Neither phrase is on the page before this change: only the new sentence writes them.
    assert.match(text, /`evaluate`/);
    assert.match(text, /evaluation issue/i);
    assert.match(text, /text[^\n]*\band code\b|\bcode[^\n]*\band text\b/i);
  });

  it('is in the intake limits page: the original waits for the evaluation issue, which is claimed first', () => {
    const text = read('design', 'intake', 'limits.md');
    assert.match(text, /evaluation issue/i);
    assert.match(text, /claimed (first|before any other)/i);
  });

  it('has a new ADR 1896 that amends the record of split-batch and says what an existing Brewery must do', () => {
    const name = readdirSync(join(docs, 'adr')).find((file) => file.startsWith('1896-'));
    assert.ok(name !== undefined, 'no docs/adr/1896-*.md');
    const text = read('adr', name);
    assert.match(text, /^# 1896\. /m);
    const status = text.split('\n').find((line) => line.startsWith('Date: ')) ?? '';
    assert.match(status, /Amends[^·]*\[1770\]\(1770-[^)]+\.md\)/);
    const linked = [...status.matchAll(/\]\((\d{4}-[^)]+\.md)\)/g)].map((match) => match[1] ?? '');
    for (const file of linked) assert.ok(readdirSync(join(docs, 'adr')).includes(file), file);
    assert.match(text, /evaluate/);
    assert.match(text, /Brewery/);
  });
});
