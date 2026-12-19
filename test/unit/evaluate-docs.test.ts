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

  it('says in the default recipes page which repository the batch of the evaluation issue writes in', () => {
    const text = read('design', 'recipes', 'defaults.md');
    const lines = text.split('\n');
    const start = lines.findIndex((line) => line.startsWith('**A change of text and code'));
    assert.ok(start >= 0, 'the page has no section of the stop');
    const end = lines.findIndex((line, at) => at > start && line.trim() === '');
    const section = lines.slice(start, end < 0 ? undefined : end).join('\n');
    // One line says the evaluation issue's batch writes in a repository, which it names as the text's.
    const says = section
      .split('\n')
      .find(
        (line) =>
          /evaluation issue/i.test(line) && /\bwrites? in\b[^\n]*\brepository\b/i.test(line),
      );
    assert.ok(says !== undefined, section);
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

describe('the stop asks about lens files only, in the docs (#2004)', () => {
  const lineStarting = (text: string, start: string): string =>
    text.split('\n').find((line) => line.startsWith(start)) ?? '';

  it('is in the openPullRequest page: the stop is for lens files, and other text is not measured', () => {
    const text = read('design', 'recipes', 'open-pull-request.md');
    const stop = text.split('\n').find((line) => line.includes('evaluate.changes.<revision>'));
    assert.match(stop ?? '', /\blens/i);
    assert.match(text, /not measured/i);
  });

  it('is in the default recipes page: lens files are asked about, other text is named as not measured', () => {
    const text = read('design', 'recipes', 'defaults.md');
    const lines = text.split('\n');
    const start = lines.findIndex((line) => line.startsWith('**A change of text and code'));
    const end = lines.findIndex((line, at) => at > start && line.trim() === '');
    const section = lines.slice(start, end < 0 ? undefined : end).join('\n');
    assert.match(section, /\blens/i);
    assert.match(section, /\bnam(?:e|es|ed)\b[^\n]*\bnot measured\b|\bnot measured\b[^\n]*\bnam/i);
  });

  it('is in the intake limits page: the order waits only for the evaluation of lens text', () => {
    const text = read('design', 'intake', 'limits.md');
    assert.match(
      lineStarting(text, '- **An order that waits for its evaluation issue**'),
      /\blens/i,
    );
  });

  it('has a new ADR 2004 that amends the record of the stop', () => {
    const name = readdirSync(join(docs, 'adr')).find((file) => file.startsWith('2004-'));
    assert.ok(name !== undefined, 'no docs/adr/2004-*.md');
    const text = read('adr', name);
    assert.match(text, /^# 2004\. /m);
    const status = text.split('\n').find((line) => line.startsWith('Date: ')) ?? '';
    assert.match(status, /Amends[^·]*\[1896\]\(1896-[^)]+\.md\)/);
    const linked = [...status.matchAll(/\]\((\d{4}-[^)]+\.md)\)/g)].map((match) => match[1] ?? '');
    for (const file of linked) assert.ok(readdirSync(join(docs, 'adr')).includes(file), file);
    assert.match(text, /\blens/i);
    assert.match(text, /not measured/i);
  });
});
