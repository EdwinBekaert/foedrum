// The docs of the later round serve starts by itself (ADR 2058): the intake page says when serve
// starts one and what it no longer does, and an accepted decision record says what counts as the
// push time and amends the record whose cancel and new order it replaces. Pure: it reads the
// repository's Markdown, no process starts.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const root = join(import.meta.dirname, '..', '..');
const read = (...path: string[]) => readFileSync(join(root, ...path), 'utf8');

describe('the docs of the later round serve starts by itself (ADR 2058)', () => {
  it('says on the intake page when serve starts a later round: not a draft, checks green, a quiet push, laterRoundAfter, and never for a Brewery batch’s pull request', () => {
    const text = read('docs', 'design', 'intake', 'open-pull-requests.md');
    assert.match(text, /later round/i);
    assert.match(text, /draft/i);
    assert.match(text, /laterRoundAfter/);
    assert.match(text, /15 minutes/);
    assert.match(text, /2058/);
    assert.doesNotMatch(text, /A person's pull request is never ordered by serve;/);
  });

  it('records it in a new ADR 2058 that is accepted, amends 1880 and says what counts as the push time', () => {
    const found = readdirSync(join(root, 'docs', 'adr')).filter(
      (name) => name.startsWith('2058-') && name.endsWith('.md'),
    );
    assert.equal(found.length, 1, found.join(', '));
    const text = read('docs', 'adr', found[0] ?? '');
    assert.match(text, /^# 2058\. /);
    const status =
      text.split('\n').find((line) => line.startsWith('Date: ')) ?? assert.fail('no status line');
    assert.match(status, /Status: Accepted/);
    assert.match(status, /Amends[^·]*\[1880\]\(1880-[^)]*\.md\)/);
    assert.match(text, /push time/i);
    assert.match(text, /15 minutes/);
    assert.match(text, /laterRoundAfter/);
  });
});
