// The recorded npm answers in test/fixtures/npm-audit/ are the only check of the shapes npm answers
// in (ADR 0119, ADR 0021): no test starts npm, so a reader of the fixtures must be told which npm
// wrote them, with which command, and how to record them again.

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const folder = join(import.meta.dirname, '..', 'fixtures', 'npm-audit');
const readme = join(folder, 'README.md');

// The README's text, or '' when there is none, so each test below fails on its own assertion.
const text = (): string => (existsSync(readme) ? readFileSync(readme, 'utf8') : '');

describe('test/fixtures/npm-audit/README.md', () => {
  it('exists beside the recorded answers', () => {
    assert.ok(existsSync(readme), 'test/fixtures/npm-audit/README.md is missing');
  });

  it('names the npm version that wrote the answers', () => {
    assert.match(text(), /\bnpm 11\.19\.0\b/);
  });

  it('names the command that was run', () => {
    assert.ok(text().includes('npm audit --omit=dev --json'), text());
  });

  it('says how to record the answers again', () => {
    assert.match(text(), /^#+ .*record(ing)? again/im);
  });

  it('names every recorded answer', () => {
    const answers = readdirSync(folder).filter((name) => name.endsWith('.json'));
    assert.ok(answers.length > 0, 'no recorded answers');
    assert.deepEqual(
      answers.filter((name) => !text().includes(name)),
      [],
    );
  });
});
