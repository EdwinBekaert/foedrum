// The docs of the sanitizer (ADR 1729): the prompt-injection row of the security page and the brewers
// page say it, and a new ADR records it as an amendment of the secret scan's ADR 1727. Pure: it reads
// the repository's Markdown, no process starts.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const root = join(import.meta.dirname, '..', '..');
const read = (...path: string[]) => readFileSync(join(root, ...path), 'utf8');

describe('the docs of the sanitizer', () => {
  it("says in the prompt-injection row of the security page that a stranger's text is cleaned of what is aimed at an AI agent and shown at a stop", () => {
    const row =
      read('docs', 'design', 'security.md')
        .split('\n')
        .find((line) => line.startsWith('| Prompt injection')) ?? assert.fail('no row');
    assert.match(row, /sanitizer/i);
    assert.match(row, /1727/);
  });

  it('keeps a secret on its own row: the stop, and no edit by Foedrum (regression test)', () => {
    const row =
      read('docs', 'design', 'security.md')
        .split('\n')
        .find((line) => line.startsWith('| Secret leakage')) ?? assert.fail('no row');
    assert.match(row, /stops the batch/);
  });

  it('describes the sanitizer on the brewers page', () => {
    const text = read('docs', 'design', 'recipes', 'brewers.md');
    assert.match(text, /sanitizer/i);
  });

  it('records the sanitizer in a new ADR that amends the secret scan of ADR 1727 and is accepted', () => {
    const dir = join(root, 'docs', 'adr');
    const amending = readdirSync(dir).filter((name) => {
      if (!name.endsWith('.md') || name.startsWith('1727-')) return false;
      const text = read('docs', 'adr', name);
      const status = text.split('\n').find((line) => line.startsWith('Date: ')) ?? '';
      return /Amends/.test(status) && status.includes('(1727-') && /sanitizer/i.test(text);
    });
    assert.ok(amending.length > 0, 'no ADR on the sanitizer amends 1727');
    for (const name of amending) {
      const status = read('docs', 'adr', name)
        .split('\n')
        .find((line) => line.startsWith('Date: '));
      assert.match(status ?? '', /Status: Accepted/, name);
    }
  });
});
