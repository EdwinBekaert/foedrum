// Two branches of the text `foedrum concurrency` edits and serve follows (#1758): a string that is no
// key of the file's object, and the line that names a cap on checks while it keeps the last counts.
// Plain text and plain data; no file is read or written.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { liveCounts, setConcurrency } from '../../src/cli/concurrency-config.ts';

describe('setConcurrency: a string that is no key', () => {
  it('refuses a file whose top level is an array holding a string with a bracket in it', () => {
    const result = setConcurrency('["}", "x"]', { concurrency: 3 });
    assert.equal(result.kind, 'refused', JSON.stringify(result));
    assert.equal('text' in result, false);
  });
});

describe('liveCounts: the line that keeps the counts', () => {
  it('names the cap on checks of the counts it keeps when it has one', () => {
    const counts = liveCounts(
      { concurrency: 2, checkConcurrency: 4 },
      () => '{ "concurrency": 0 }',
    );
    const lines = counts.refresh();
    assert.equal(lines.length, 1, JSON.stringify(lines));
    assert.match(lines[0] ?? '', /keeping concurrency 2, checkConcurrency 4$/);
  });
});
