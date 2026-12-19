// A mutant a round dismissed is named once in the merge brief, whether the dismissal, the later
// Brett attempt's record or both say it (#1992).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DISMISSED_AS_EQUIVALENT, dismissedTexts } from '../../src/engine/survivors.ts';
import type { MutantRecord } from '../../src/schemas/events.ts';

const same = (text: string) => text;
const edit = { original: 'return a;', replacement: 'return b;' };
const dismissal = (line: number, why = 'never differs') => ({
  file: 'src/a.ts',
  line,
  ...edit,
  why,
});
const record = (line: number, why = 'never differs'): MutantRecord => ({
  file: 'src/a.ts',
  line,
  description: 'swap',
  ...edit,
  verdict: { kind: 'invalid', reason: `${DISMISSED_AS_EQUIVALENT}${why}` },
  durationMs: 0,
});

describe('dismissedTexts with the dismissals themselves', () => {
  it('names a dismissal that no record holds', () => {
    assert.deepStrictEqual(dismissedTexts([], same, [dismissal(3)]), [
      'dismissed as equivalent: src/a.ts:3 return a; → return b;: never differs',
    ]);
  });

  it('names a dismissal the later attempt records again once', () => {
    assert.deepStrictEqual(dismissedTexts([record(3)], same, [dismissal(3)]), [
      'dismissed as equivalent: src/a.ts:3 return a; → return b;: never differs',
    ]);
  });

  it('names both when the place or the reason differs', () => {
    const texts = dismissedTexts([record(4), record(3, 'another reason')], same, [dismissal(3)]);
    assert.deepStrictEqual(texts, [
      'dismissed as equivalent: src/a.ts:3 return a; → return b;: never differs',
      'dismissed as equivalent: src/a.ts:4 return a; → return b;: never differs',
      'dismissed as equivalent: src/a.ts:3 return a; → return b;: another reason',
    ]);
  });

  it('names an edit that has an original and no replacement with an empty replacement', () => {
    const { replacement: _left, ...noReplacement } = record(3);
    assert.deepStrictEqual(dismissedTexts([noReplacement], same), [
      'dismissed as equivalent: src/a.ts:3 return a; → : never differs',
    ]);
  });

  it('names a dismissal with a long reason once, as the record cut it', () => {
    const why = 'x'.repeat(600);
    const kept = `${DISMISSED_AS_EQUIVALENT}${why}`.replace(/\s+/g, ' ').slice(0, 499);
    const cut: MutantRecord = {
      ...record(3),
      verdict: { kind: 'invalid', reason: `${kept}…` },
    };
    const texts = dismissedTexts([cut], same, [dismissal(3, why)]);
    assert.deepStrictEqual(texts, [
      `dismissed as equivalent: src/a.ts:3 return a; → return b;: ${kept.slice(DISMISSED_AS_EQUIVALENT.length)}…`,
    ]);
  });

  it('leaves out the reason of a dismissal that looks like a secret', () => {
    const why = ['ghp', 'A1b2'.repeat(9)].join('_');
    assert.deepStrictEqual(dismissedTexts([], same, [dismissal(3, why)]), [
      'dismissed as equivalent: src/a.ts:3 return a; → return b;: [left out: a name that looks like a secret]',
    ]);
  });

  it('names a different edit at the same place and reason apart', () => {
    const other = { ...record(3), replacement: 'return c;' };
    assert.equal(dismissedTexts([other], same, [dismissal(3)]).length, 2);
  });
});
