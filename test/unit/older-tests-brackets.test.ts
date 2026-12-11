// The paths of a map line whose note in brackets holds a comma or the word `and` (#1749): the note
// is no place of the line, whatever it says.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mapPaths } from '../../src/checks/older-tests.ts';

describe('mapPaths: a note in brackets after a path', () => {
  it('holds no path when it has a comma', () => {
    assert.deepEqual(mapPaths('- src/x.ts (new, empty) — why'), ['src/x.ts']);
  });

  it('holds no path when it has the word and', () => {
    assert.deepEqual(mapPaths('- src/x.ts (moved and renamed) — why'), ['src/x.ts']);
  });

  it('leaves the paths around it', () => {
    assert.deepEqual(mapPaths('- src/a.ts (new, empty) and src/b.ts:3 (old) — why'), [
      'src/a.ts',
      'src/b.ts',
    ]);
  });
});
