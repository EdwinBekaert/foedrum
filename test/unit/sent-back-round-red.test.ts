// A Gauger round the red proof's own failure sent back is the round red refused: it has that round's
// sender and its first round. The red step's id is passed on, since a failed route says only which step
// it came from, and a mutant step's failed route is no red failure.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  sentBackByCellarman,
  sentBackRound,
  sentFromCellarman,
} from '../../src/checks/step-commits.ts';
import type { Event } from '../../src/schemas/events.ts';
import {
  attemptStartedAt,
  gaugeSentBack,
  redFailedAt,
  retryStartedAt,
  tipOf,
} from '../helpers/gauge-attempts.ts';
import { batchOf } from '../helpers/rewind-events.ts';

const base = 'a'.repeat(40);
const secondStart = 'b'.repeat(40);
const thirdStart = 'c'.repeat(40);
const fourthStart = 'd'.repeat(40);
const retryStart = 'e'.repeat(40);
const cellarman = (stepId: string) => stepId === 'implement';
const named = { tests: ['adds two numbers'], regressionTests: [] };
const noTestFails = 'no test fails, so none shows the behaviour missing';
const failed = { kind: 'failed', retryable: false, reason: 'no commit' } as const;

const first = attemptStartedAt('gauge', 1, base, { output: named });
const refused = (attempt: number): Event[] => redFailedAt(attempt, noTestFails);

/** A first round, a round `from` sent back, red's refusal of it and the round red's failure sent back. */
const afterRefusal = (from: string, why: 'findings' | 'failed'): Event[] => [
  ...first,
  ...gaugeSentBack(2, from, why, secondStart),
  ...refused(1),
  ...gaugeSentBack(3, 'red', 'failed', thirdStart),
];

describe('sentBackByCellarman for a round the red proof sent back (#1937)', () => {
  for (const [from, why] of [
    ['implement', 'findings'],
    ['implement', 'failed'],
    ['taste-tests', 'findings'],
    ['mutants', 'findings'],
  ] as const) {
    it(`is true for a round red sent back after the ${why} route of step ${from} sent back the round it refused`, () => {
      const batch = batchOf(afterRefusal(from, why));
      assert.equal(sentBackByCellarman(batch, 'gauge', 3, cellarman, 'red'), true);
    });
  }

  it('follows a chain of red failures back to the round red first refused', () => {
    const batch = batchOf([
      ...afterRefusal('implement', 'findings'),
      ...refused(2),
      ...gaugeSentBack(4, 'red', 'failed', fourthStart),
    ]);
    assert.equal(sentBackByCellarman(batch, 'gauge', 4, cellarman, 'red'), true);
  });

  it('follows the retry of a round red sent back to the round red refused', () => {
    const batch = batchOf([
      ...first,
      ...gaugeSentBack(2, 'implement', 'findings', secondStart),
      ...refused(1),
      ...attemptStartedAt('gauge', 3, thirdStart, { route: { from: 'red', why: 'failed' } }).map(
        (event) => (event.type === 'step.finished' ? { ...event, outcome: failed } : event),
      ),
      ...retryStartedAt(4, retryStart),
    ]);
    assert.equal(sentBackByCellarman(batch, 'gauge', 4, cellarman, 'red'), true);
  });

  it('is false for a round red sent back after the failed route of a mutant step: regression test', () => {
    const batch = batchOf(afterRefusal('mutants', 'failed'));
    assert.equal(sentBackByCellarman(batch, 'gauge', 3, cellarman, 'red'), false);
  });

  it('is false for a round red sent back after a round no route scheduled: regression test', () => {
    const batch = batchOf([
      ...first,
      ...attemptStartedAt('gauge', 2, secondStart),
      ...refused(1),
      ...gaugeSentBack(3, 'red', 'failed', thirdStart),
    ]);
    assert.equal(sentBackByCellarman(batch, 'gauge', 3, cellarman, 'red'), false);
  });

  it('is false for a round red sent back when no round came before it: regression test', () => {
    const batch = batchOf(gaugeSentBack(1, 'red', 'failed', base));
    assert.equal(sentBackByCellarman(batch, 'gauge', 1, cellarman, 'red'), false);
  });

  it('is false for the failed route of a mutant step after a Cellarman-sent round: regression test', () => {
    const batch = batchOf([
      ...first,
      ...gaugeSentBack(2, 'implement', 'findings', secondStart),
      ...refused(1),
      ...gaugeSentBack(3, 'mutants', 'failed', thirdStart),
    ]);
    assert.equal(sentBackByCellarman(batch, 'gauge', 3, cellarman, 'red'), false);
  });

  it('is false for a failed route of a step that is not the red step it is given: regression test', () => {
    const batch = batchOf(afterRefusal('implement', 'findings'));
    assert.equal(sentBackByCellarman(batch, 'gauge', 3, cellarman, 'verify'), false);
  });

  it('is false for a round red sent back when no red step is given: regression test', () => {
    const batch = batchOf(afterRefusal('implement', 'findings'));
    assert.equal(sentBackByCellarman(batch, 'gauge', 3, cellarman), false);
  });
});

describe('sentFromCellarman for a round the red proof sent back (#1937)', () => {
  for (const why of ['findings', 'failed'] as const) {
    it(`is true for a round red sent back after the ${why} route of the Cellarman's step`, () => {
      const batch = batchOf(afterRefusal('implement', why));
      assert.equal(sentFromCellarman(batch, 'gauge', cellarman, 'red'), true);
    });
  }

  it('follows a chain of red failures back to the Cellarman-sent round', () => {
    const batch = batchOf([
      ...afterRefusal('implement', 'findings'),
      ...refused(2),
      ...gaugeSentBack(4, 'red', 'failed', fourthStart),
    ]);
    assert.equal(sentFromCellarman(batch, 'gauge', cellarman, 'red'), true);
  });

  it("is false for a round red sent back after a Taster's findings route: regression test", () => {
    const batch = batchOf(afterRefusal('taste-tests', 'findings'));
    assert.equal(sentFromCellarman(batch, 'gauge', cellarman, 'red'), false);
  });

  it('is false for a round red sent back after a round no route scheduled: regression test', () => {
    const batch = batchOf([
      ...first,
      ...attemptStartedAt('gauge', 2, secondStart),
      ...refused(1),
      ...gaugeSentBack(3, 'red', 'failed', thirdStart),
    ]);
    assert.equal(sentFromCellarman(batch, 'gauge', cellarman, 'red'), false);
  });

  it('is false for a round red sent back when no red step is given: regression test', () => {
    const batch = batchOf(afterRefusal('implement', 'findings'));
    assert.equal(sentFromCellarman(batch, 'gauge', cellarman), false);
  });
});

describe('sentBackRound for a round the red proof sent back (#1937)', () => {
  it("names a round red sent back with the first round's red tests, as it names the round red refused", () => {
    const batch = batchOf(afterRefusal('implement', 'findings'));
    assert.deepEqual(sentBackRound(batch, 'gauge', cellarman, false, 'red'), {
      from: thirdStart,
      redTests: ['adds two numbers'],
      first: { from: base, to: tipOf(1) },
    });
  });

  it('names a round red sent back twice, with the first round of the run as its first round', () => {
    const batch = batchOf([
      ...afterRefusal('implement', 'findings'),
      ...refused(2),
      ...gaugeSentBack(4, 'red', 'failed', fourthStart),
    ]);
    assert.deepEqual(sentBackRound(batch, 'gauge', cellarman, false, 'red'), {
      from: fourthStart,
      redTests: ['adds two numbers'],
      first: { from: base, to: tipOf(1) },
    });
  });

  it('names no round for a round red sent back after the failed route of a mutant step: regression test', () => {
    const batch = batchOf(afterRefusal('mutants', 'failed'));
    assert.equal(sentBackRound(batch, 'gauge', cellarman, false, 'red'), undefined);
  });

  it('names no round for a round red sent back after a round no route scheduled: regression test', () => {
    const batch = batchOf([
      ...first,
      ...attemptStartedAt('gauge', 2, secondStart),
      ...refused(1),
      ...gaugeSentBack(3, 'red', 'failed', thirdStart),
    ]);
    assert.equal(sentBackRound(batch, 'gauge', cellarman, false, 'red'), undefined);
  });

  it('names no round for a round red sent back when no red step is given: regression test', () => {
    const batch = batchOf(afterRefusal('implement', 'findings'));
    assert.equal(sentBackRound(batch, 'gauge', cellarman), undefined);
  });
});
