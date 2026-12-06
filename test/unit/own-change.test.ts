// Whether a merge left the batch's own change as it was (#1402): the diff of the batch against its
// base, before and after the merge, compared on the lines the batch added and removed, not on where
// they sit or what main put around them. Pure: the two diffs are given.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sameOwnChange } from '../../src/engine/own-change.ts';

interface Hunk {
  /** The line the hunk starts at in the old file, which moves when main edits above it. */
  at?: number;
  context?: readonly string[];
  removed?: readonly string[];
  added?: readonly string[];
}

/** A git diff of `path`, as `git diff <base>...HEAD` prints it, with `hunks`. */
const diffOf = (path: string, hunks: readonly Hunk[], index = 'a1b2c3d..e4f5a6b'): string =>
  [
    `diff --git a/${path} b/${path}`,
    `index ${index} 100644`,
    `--- a/${path}`,
    `+++ b/${path}`,
    ...hunks.flatMap(({ at = 10, context = ['  keep();'], removed = [], added = [] }) => [
      `@@ -${at},${context.length + removed.length} +${at},${context.length + added.length} @@`,
      ...context,
      ...removed.map((line) => `-${line}`),
      ...added.map((line) => `+${line}`),
    ]),
    '',
  ].join('\n');

const own: Hunk = { removed: ['  total = a + b;'], added: ['  total = a + b + fee;'] };

describe('sameOwnChange: a merge that left the batch change as it was (#1402)', () => {
  it('is the same for the identical diff', () => {
    const diff = diffOf('src/pay.ts', [own]);
    assert.equal(sameOwnChange(diff, diff), true);
  });

  it('is the same when the hunk sits at other lines and the file has another blob id: main moved what is above it', () => {
    const before = diffOf('src/pay.ts', [{ ...own, at: 10 }], 'a1b2c3d..e4f5a6b');
    const after = diffOf('src/pay.ts', [{ ...own, at: 42 }], '1111111..2222222');
    assert.equal(sameOwnChange(before, after), true);
  });

  it('is the same when main changed the lines around the hunk, which are context only', () => {
    const before = diffOf('src/pay.ts', [{ ...own, context: ['  const a = 1;', '  keep();'] }]);
    const after = diffOf('src/pay.ts', [{ ...own, context: ['  const a = 2;', '  keep();'] }]);
    assert.equal(sameOwnChange(before, after), true);
  });

  it('is the same when the files come in another order', () => {
    const one = diffOf('src/a.ts', [own]);
    const two = diffOf('src/b.ts', [{ added: ['  more();'] }]);
    assert.equal(sameOwnChange(`${one}${two}`, `${two}${one}`), true);
  });

  it('is the same for two empty diffs: a batch with no change of its own', () => {
    assert.equal(sameOwnChange('', ''), true);
  });
});

describe('sameOwnChange: a merge that changed the batch change (#1402)', () => {
  it('differs when the Blender edited a line inside a hunk the batch added', () => {
    const before = diffOf('src/pay.ts', [own]);
    const after = diffOf('src/pay.ts', [
      { removed: own.removed ?? [], added: ['  total = a + b + fee + tax;'] },
    ]);
    assert.equal(sameOwnChange(before, after), false);
  });

  it('differs when the merge dropped a line the batch added', () => {
    const before = diffOf('src/pay.ts', [{ added: ['  one();', '  two();'] }]);
    const after = diffOf('src/pay.ts', [{ added: ['  one();'] }]);
    assert.equal(sameOwnChange(before, after), false);
  });

  it('differs when the merge added a line to the batch change', () => {
    const before = diffOf('src/pay.ts', [{ added: ['  one();'] }]);
    const after = diffOf('src/pay.ts', [{ added: ['  one();', '  two();'] }]);
    assert.equal(sameOwnChange(before, after), false);
  });

  it('differs when a line the batch removed is kept after the merge', () => {
    const before = diffOf('src/pay.ts', [{ removed: ['  old();'], added: ['  fresh();'] }]);
    const after = diffOf('src/pay.ts', [{ added: ['  fresh();'] }]);
    assert.equal(sameOwnChange(before, after), false);
  });

  it('differs when a line the batch added is removed after the merge, though the line itself is as it was', () => {
    const before = diffOf('src/pay.ts', [{ added: ['  same();'] }]);
    const after = diffOf('src/pay.ts', [{ removed: ['  same();'] }]);
    assert.equal(sameOwnChange(before, after), false);
  });

  it('differs when the same lines are in another file', () => {
    const before = diffOf('src/a.ts', [own]);
    const after = diffOf('src/b.ts', [own]);
    assert.equal(sameOwnChange(before, after), false);
  });

  it('differs when the merge added a file to the batch change', () => {
    const before = diffOf('src/a.ts', [own]);
    const after = `${before}${diffOf('src/b.ts', [{ added: ['  more();'] }])}`;
    assert.equal(sameOwnChange(before, after), false);
  });

  it('differs when the batch change is empty before and not after', () => {
    assert.equal(sameOwnChange('', diffOf('src/a.ts', [own])), false);
  });

  it('differs when the lines of a file come in another order', () => {
    const before = diffOf('src/a.ts', [{ added: ['  one();', '  two();'] }]);
    const after = diffOf('src/a.ts', [{ added: ['  two();', '  one();'] }]);
    assert.equal(sameOwnChange(before, after), false);
  });

  it('differs when a hunk the batch changed moved to the other side of one main added, with a line of the Blender in it', () => {
    const before = diffOf('src/a.ts', [
      { ...own, at: 5 },
      { at: 80, added: ['  tail();'] },
    ]);
    const after = diffOf('src/a.ts', [
      { ...own, at: 9 },
      { at: 84, added: ['  tail();', '  blended();'] },
    ]);
    assert.equal(sameOwnChange(before, after), false);
  });
});

describe('sameOwnChange: a file of the batch change with no hunk (#1402)', () => {
  /** A binary file's section, which git writes with no hunk: its blob ids are all there is. */
  const binary = (index: string): string =>
    [
      'diff --git a/logo.png b/logo.png',
      `index ${index} 100644`,
      'Binary files a/logo.png and b/logo.png differ',
      '',
    ].join('\n');

  it("differs when the merge left the binary file another blob, as main's side of a conflict", () => {
    const before = `${diffOf('src/a.ts', [own])}${binary('1111111..2222222')}`;
    const after = `${diffOf('src/a.ts', [own], '9f8e7d6..0a1b2c3')}${binary('1111111..3333333')}`;
    assert.equal(sameOwnChange(before, after), false);
  });

  it('is the same when the binary file keeps its blob, though the code file beside it has another', () => {
    const before = `${diffOf('src/a.ts', [own])}${binary('1111111..2222222')}`;
    const after = `${diffOf('src/a.ts', [own], '9f8e7d6..0a1b2c3')}${binary('1111111..2222222')}`;
    assert.equal(sameOwnChange(before, after), true);
  });
});
