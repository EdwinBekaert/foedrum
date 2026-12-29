// The design pages of the recipes per repository: the labels that name a version, the list each
// repository's sub-orders are held to, and which batches a recipe's limit counts. Pure: it reads the
// repository's files, no process starts.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const intake = join(import.meta.dirname, '..', '..', 'docs', 'design', 'intake');
const read = (page: string) => readFileSync(join(intake, page), 'utf8');
/** The lines of `page`, which holds a sentence to a line, that hold every one of `words`. */
const sentences = (page: string, ...words: readonly RegExp[]): string =>
  read(page)
    .split('\n')
    .filter((line) => words.every((word) => word.test(line)))
    .join('\n');

describe('the design pages of the recipes per repository', () => {
  it('describes on the routing page the labels that name a version, and the commit it is read at', () => {
    const page = read('routing.md');

    for (const origin of ['project', 'brewery', 'default']) {
      assert.ok(page.includes(`recipe:${origin}/`), `no recipe:${origin}/ label`);
    }
    assert.notEqual(sentences('routing.md', /recipe/i, /each repository/i, /commit/i), '');
  });

  it("says on the work-breakdown page that a sub-order's recipe is one of its own repository's list", () => {
    assert.notEqual(sentences('work-breakdown.md', /recipe/i, /own repository/i), '');
  });

  it("says on the limits page whose limit holds and which repository's batches it counts", () => {
    assert.notEqual(sentences('limits.md', /concurrency|limit/i, /version/i, /repositor/i), '');
  });
});
