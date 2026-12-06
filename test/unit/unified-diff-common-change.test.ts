// The lines two changes to the same tip both added (ADR 1477).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { commonChange, type DiffFile } from '../../src/formats/unified-diff.ts';

describe('commonChange', () => {
  it('keeps the lines of a file both changes added, with their text, out of order and across files', () => {
    const batch: DiffFile[] = [
      { newPath: 'src/b.ts', added: ['b9', 'b2'], addedAt: [9, 2], removed: [] },
      { newPath: 'src/a.ts', added: ['a5', 'a1', 'a3'], addedAt: [5, 1, 3], removed: [] },
    ];
    const round: DiffFile[] = [
      { newPath: 'src/a.ts', added: ['a3', 'a5'], addedAt: [3, 5], removed: [] },
      { newPath: 'src/b.ts', added: ['b2'], addedAt: [2], removed: [] },
    ];
    assert.deepEqual(commonChange(batch, round), [
      { newPath: 'src/b.ts', added: ['b2'], addedAt: [2], removed: [] },
      { newPath: 'src/a.ts', added: ['a5', 'a3'], addedAt: [5, 3], removed: [] },
    ]);
  });

  it('leaves no line of a file the round did not change, and none of a file only the round changed', () => {
    const batch: DiffFile[] = [
      { newPath: 'src/a.ts', added: ['a1'], addedAt: [1], removed: [] },
      { oldPath: 'src/gone.ts', added: [], addedAt: [], removed: ['x'] },
    ];
    const round: DiffFile[] = [
      { newPath: 'src/base.ts', added: ['m1'], addedAt: [1], removed: [] },
      { oldPath: 'src/gone.ts', added: [], addedAt: [], removed: ['x'] },
    ];
    assert.deepEqual(commonChange(batch, round), [
      { newPath: 'src/a.ts', added: [], addedAt: [], removed: [] },
      { oldPath: 'src/gone.ts', added: [], addedAt: [], removed: ['x'] },
    ]);
  });

  it('takes a file whose lines are not recorded for one that added none', () => {
    const batch: DiffFile[] = [{ newPath: 'src/a.ts', added: ['a1'], removed: [] }];
    const round: DiffFile[] = [{ newPath: 'src/a.ts', added: ['a1'], addedAt: [1], removed: [] }];
    assert.deepEqual(commonChange(batch, round), [
      { newPath: 'src/a.ts', added: [], addedAt: [], removed: [] },
    ]);
  });
});
