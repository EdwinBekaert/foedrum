// The docs of the Barkeeper's issue commands, its send-back and its overview, and the ADR that
// records why. Pure: it reads the repository's Markdown, no process starts.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const root = join(import.meta.dirname, '..', '..');
const read = (...path: string[]) => readFileSync(join(root, ...path), 'utf8');

/** `page` says each of `words`. */
const says = (page: string, words: readonly string[]): void => {
  const text = read('docs', 'design', ...page.split('/'));
  assert.deepEqual(
    words.filter((word) => !text.includes(word)),
    [],
    `${page} does not say them`,
  );
};

describe('the pages of what the Barkeeper does on GitHub', () => {
  it('commands.md names each new command', () => {
    says('humans/commands.md', [
      'foedrum group',
      'foedrum file',
      'foedrum label',
      'foedrum close',
      'foedrum send-back',
      'foedrum barkeeper --json',
    ]);
  });

  it('github.md says what a grouped original is marked with', () => {
    says('humans/github.md', ['foedrum:grouped']);
  });

  it('target-issues.md says the intake leaves a grouped issue alone', () => {
    says('intake/target-issues.md', ['foedrum:grouped']);
  });

  it('a new ADR records the decision', () => {
    const [record, ...others] = readdirSync(join(root, 'docs', 'adr')).filter((name) =>
      name.startsWith('2228-'),
    );
    assert.ok(record, 'docs/adr has no 2228-<slug>.md');
    assert.deepEqual(others, []);
    assert.match(read('docs', 'adr', record), /^# 2228\. \S/);
  });
});
