// The shape of a hunk in the comparison of the batch's own change before and after a merge (#1402,
// ADR 1402): a changed line moved past an unchanged line between two changed lines, or a hunk split
// in two, is a change; the unchanged lines at the edges of a hunk are main's to move.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sameOwnChange } from '../../src/engine/own-change.ts';

/** A diff of one file with one hunk made of `lines`, each already marked with its space, plus or minus. */
const hunk = (...lines: string[]): string =>
  [
    'diff --git a/src/a.ts b/src/a.ts',
    'index 1111111..2222222 100644',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -10,6 +10,6 @@',
    ...lines,
    '',
  ].join('\n');

describe('sameOwnChange: the shape of a hunk (#1402)', () => {
  it('differs when an unchanged line the batch sat above moved between two of its changed lines', () => {
    const before = hunk('+  guard();', '+  log();', '   run();');
    const after = hunk('+  guard();', '   run();', '+  log();');
    assert.equal(sameOwnChange(before, after), false);
  });

  it('differs when the unchanged lines between two changed lines are one more', () => {
    const before = hunk('-  old();', '   run();', '+  fresh();');
    const after = hunk('-  old();', '   run();', '   walk();', '+  fresh();');
    assert.equal(sameOwnChange(before, after), false);
  });

  it('differs when the changed lines are one hunk before the merge and two after it', () => {
    const before = hunk('+  one();', '+  two();');
    const after = [hunk('+  one();'), '@@ -40,3 +40,3 @@', '+  two();', ''].join('\n');
    assert.equal(sameOwnChange(before, after), false);
  });

  it('is the same when the unchanged lines at the edges of the hunk are not those it had', () => {
    const before = hunk('   a();', '-  old();', '+  fresh();', '   b();', '   c();');
    const after = hunk('   x();', '   y();', '-  old();', '+  fresh();', '   z();');
    assert.equal(sameOwnChange(before, after), true);
  });

  it('is the same when the two changed lines keep the unchanged lines between them', () => {
    const before = hunk('   a();', '-  old();', '   run();', '+  fresh();', '   b();');
    const after = hunk('   x();', '-  old();', '   run();', '+  fresh();');
    assert.equal(sameOwnChange(before, after), true);
  });
});

describe('sameOwnChange: the function a hunk sits in (#1402)', () => {
  /** One hunk at `at` whose header names the function git found above it. */
  const inFunction = (at: number, where: string, ...lines: string[]): string =>
    [
      'diff --git a/src/a.ts b/src/a.ts',
      'index 1111111..2222222 100644',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      `@@ -${at},4 +${at},5 @@ ${where}`,
      ...lines,
      '',
    ].join('\n');

  it('differs when the merge moved the batch lines into another function', () => {
    const before = inFunction(10, 'export function guarded() {', '   check();', '+  purge();');
    const after = inFunction(10, 'export function open() {', '   check();', '+  purge();');
    assert.equal(sameOwnChange(before, after), false);
  });

  it('is the same when main moved the function the hunk sits in to other lines', () => {
    const before = inFunction(10, 'export function guarded() {', '   check();', '+  purge();');
    const after = inFunction(42, 'export function guarded() {', '   check();', '+  purge();');
    assert.equal(sameOwnChange(before, after), true);
  });
});
