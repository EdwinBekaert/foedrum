// What a person's answer leaves in the folded batch and in `foedrum lenses` where no lens can own a
// fixed finding, and which step and recipe own one when more than one could.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { recipesRun } from '../../src/cli/brewer-report.ts';
import { type LensSource, lensReport } from '../../src/cli/lens-report.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { recipeChosenBy } from '../helpers/events.ts';
import { blockedAndAnswered } from '../helpers/lens-answer.ts';
import { attempt, blocked, finding, kept, ordered } from '../helpers/lens-events.ts';

// nip: `together` runs correctness and security in one Taster; stout: `together` runs acceptance.
const source: LensSource = {
  lenses: [
    { name: 'diff/acceptance', path: 'defaults/lenses/diff/acceptance.md' },
    { name: 'diff/correctness', path: 'defaults/lenses/diff/correctness.md' },
    { name: 'diff/security', path: 'lenses/diff/security.md' },
  ],
  step: (recipe, stepId) => {
    if (recipe === 'nip' && stepId === 'together') {
      return { lens: undefined, together: ['diff/correctness', 'diff/security'] };
    }
    if (recipe === 'nip' && stepId === 'correctness') return { lens: 'diff/correctness' };
    if (recipe === 'nip' && stepId === 'acceptance') return { lens: 'diff/acceptance' };
    if (recipe === 'stout' && stepId === 'together') return { lens: 'diff/acceptance' };
    return undefined;
  },
};
const wordsOf = (events: readonly Event[], name: string) =>
  lensReport(fold(events), source, recipesRun(events)).lenses.find((each) => each.name === name)
    ?.words;

describe('a fixed finding is kept with the step and attempt that raised it (ADR 0837)', () => {
  it('keeps no fix of a finding that no attempt of the batch raised', () => {
    const own = finding('src/a.ts', 1, 'diff/security');
    const events = [
      ...ordered('b1', 1, 'nip'),
      ...attempt('b1', 'together', 1, blocked, { findings: kept(0, own) }),
      // The stop lists a second finding that no attempt of the batch recorded.
      ...blockedAndAnswered('together', 1, [own, finding('src/other.ts', 9, 'diff/security')], {
        fix: [1, 2],
        ignore: [],
        words: { call: [1, 2] },
      }).slice(3),
    ];
    assert.deepStrictEqual(
      fold(events)
        .batches.get('b1')
        ?.fixed?.map(({ finding: each }) => each.file),
      ['src/a.ts'],
    );
    assert.deepStrictEqual(wordsOf(events, 'diff/security'), {
      context: 0,
      call: 1,
      engine: 0,
      none: 0,
    });
  });

  it('keeps a finding that two blocked steps raised alike under the step of the stop', () => {
    const same = finding('src/same.ts', 3);
    const events = [
      ...ordered('b1', 1, 'nip'),
      ...blockedAndAnswered('correctness', 1, [same], { fix: [1], ignore: [] }),
      ...blockedAndAnswered('acceptance', 1, [same], { fix: [], ignore: [1] }),
    ];
    const batch = fold(events).batches.get('b1');
    assert.deepStrictEqual(
      batch?.fixed?.map(({ stepId }) => stepId),
      ['correctness'],
    );
    assert.deepStrictEqual(
      batch?.ignored?.map(({ stepId }) => stepId),
      ['acceptance'],
    );
  });
});

describe('a fixed finding is counted under the lens that owns it (ADR 0837)', () => {
  it('counts no word for a finding of a lens the step does not run, beside one it does', () => {
    const own = finding('src/a.ts', 1, 'diff/correctness');
    const alien = finding('src/b.ts', 2, 'diff/acceptance');
    const events = [
      ...ordered('b1', 1, 'nip'),
      ...blockedAndAnswered('together', 1, [own, alien], {
        fix: [1, 2],
        ignore: [],
        words: { call: [1], context: [2] },
      }),
    ];
    assert.deepStrictEqual(wordsOf(events, 'diff/correctness'), {
      context: 0,
      call: 1,
      engine: 0,
      none: 0,
    });
    assert.equal(wordsOf(events, 'diff/acceptance'), undefined);
  });

  it('counts the word under the lens of the recipe the attempt ran under, not the one chosen after', () => {
    const answered = blockedAndAnswered(
      'together',
      1,
      [finding('src/a.ts', 1, 'diff/correctness')],
      { fix: [1], ignore: [], words: { call: [1] } },
    );
    // A person chose stout after the attempt, whose `together` runs another lens.
    const events = [
      ...ordered('b1', 1, 'nip'),
      ...answered.slice(0, 3),
      recipeChosenBy.human({ batchId: 'b1', recipe: 'stout' }),
      ...answered.slice(3),
    ];
    assert.deepStrictEqual(wordsOf(events, 'diff/correctness'), {
      context: 0,
      call: 1,
      engine: 0,
      none: 0,
    });
    assert.equal(wordsOf(events, 'diff/acceptance'), undefined);
  });
});
