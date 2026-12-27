// Two things the Barkeeper's texts must not get wrong, as following them would end in a refusal.
// Pure: it reads the guide and the brewer file, no process starts.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const defaults = join(import.meta.dirname, '..', '..', 'defaults');
const read = (...path: string[]) => readFileSync(join(defaults, ...path), 'utf8');

describe("the Barkeeper's texts", () => {
  // `send-back` refuses every Stuck batch.
  it('gets a failed pull request out with a rewind and a note, not with send-back', () => {
    const row = read('barkeeper', 'guide.md')
      .split('\n')
      .find((line) => line.startsWith('| `pull_request_failed` |'));
    assert.match(row ?? '', /`foedrum rewind` with a `--note`/);
    assert.doesNotMatch(row ?? '', /send-back/);
  });

  // `note` refuses a `--reason`, which every other command that changes something takes.
  it('says a note needs no yes, no --reason and no right', () => {
    assert.match(
      read('brewers', 'barkeeper.md'),
      /`foedrum note` needs no yes of the engineer, no `--reason` and no right/,
    );
  });
});
