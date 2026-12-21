// The edges of withoutMoved: a diff file that has no new path (a deleted file) or no line numbers of
// its added lines is passed through as it is, never filtered by a moved line of another file.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withoutMoved } from '../../src/checks/moved-lines.ts';
import type { DiffFile } from '../../src/formats/unified-diff.ts';
import { moved } from '../helpers/adr-list.ts';
import { colouredMoveDiff, LIMIT, RATE } from '../helpers/moved-diff.ts';

const path = 'src/calc.ts';

describe('withoutMoved, files it leaves as they are', () => {
  it('leaves a deleted file, which has no new path, whatever lines the coloured diff moved', () => {
    const deleted: DiffFile = { oldPath: path, added: [RATE], addedAt: [2], removed: [LIMIT] };
    assert.deepEqual(withoutMoved([deleted], colouredMoveDiff(path, moved)), [deleted]);
  });

  it('leaves a file whose added lines have no numbers, since no line of it can be told as moved', () => {
    const unnumbered: DiffFile = { newPath: path, added: [RATE, LIMIT], removed: [] };
    assert.deepEqual(withoutMoved([unnumbered], colouredMoveDiff(path, moved)), [unnumbered]);
  });
});
