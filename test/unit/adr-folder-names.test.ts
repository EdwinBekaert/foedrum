// The ADR index skips a file whose name is no record's and names no problem for it, so only the
// names in docs/adr/ show that it reads them all.

import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { isRecordName } from '../../src/checks/adr-records.ts';

const folder = join(import.meta.dirname, '..', '..', 'docs', 'adr');

describe('the file names in docs/adr/', () => {
  it('are record names for every Markdown file but README.md', () => {
    const skipped = readdirSync(folder).filter(
      (name) => name.endsWith('.md') && name !== 'README.md' && !isRecordName(name),
    );
    assert.deepEqual(skipped, []);
  });
});
