// The recorded npm answers in test/fixtures/npm-audit/ are the only check of the shapes npm answers
// in (ADR 0119, ADR 0021): no test starts npm. An answer the README does not name cannot be
// recorded again from its notes, so a new answer without a line there fails this test.

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const folder = join(import.meta.dirname, '..', 'fixtures', 'npm-audit');
const readme = join(folder, 'README.md');

describe('test/fixtures/npm-audit/README.md', () => {
  it('names every recorded answer', () => {
    const answers = readdirSync(folder).filter((name) => name.endsWith('.json'));
    assert.ok(answers.length > 0, 'no recorded answers');
    assert.ok(existsSync(readme), 'test/fixtures/npm-audit/README.md is missing');
    const text = readFileSync(readme, 'utf8');
    assert.deepEqual(
      answers.filter((name) => !text.includes(name)),
      [],
    );
  });
});
