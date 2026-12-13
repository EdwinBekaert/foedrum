// Which step's route scheduled the round a step's latest success ends (ADR 1798f): only a route of
// the Cellarman's lets a Gauger round correct a line the first round added.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sentFromCellarman } from '../../src/checks/step-commits.ts';
import { attemptStartedAt } from '../helpers/gauge-attempts.ts';
import { batchOf } from '../helpers/rewind-events.ts';

const base = 'a'.repeat(40);
const roundStart = 'd'.repeat(40);
const cellarman = (stepId: string) => stepId === 'implement';
const first = attemptStartedAt('gauge', 1, base);

describe('sentFromCellarman (ADR 1798f)', () => {
  for (const [from, why] of [
    ['implement', 'findings'],
    ['implement', 'failed'],
  ] as const) {
    it(`is true for a ${why} route of the Cellarman's step`, () => {
      const batch = batchOf([
        ...first,
        ...attemptStartedAt('gauge', 2, roundStart, { route: { from, why } }),
      ]);
      assert.equal(sentFromCellarman(batch, 'gauge', cellarman), true);
    });
  }

  for (const from of ['mutants', 'taste']) {
    it(`is false for a findings route of step ${from}, which is not the Cellarman's`, () => {
      const batch = batchOf([
        ...first,
        ...attemptStartedAt('gauge', 2, roundStart, { route: { from, why: 'findings' } }),
      ]);
      assert.equal(sentFromCellarman(batch, 'gauge', cellarman), false);
    });
  }

  it('is false for a round no route scheduled', () => {
    const batch = batchOf([...first, ...attemptStartedAt('gauge', 2, roundStart)]);
    assert.equal(sentFromCellarman(batch, 'gauge', cellarman), false);
  });

  it('is false for a step that has not succeeded', () => {
    const batch = batchOf(attemptStartedAt('gauge', 1, base).slice(0, 2));
    assert.equal(sentFromCellarman(batch, 'gauge', cellarman), false);
  });

  it('is false for a step the batch does not hold', () => {
    assert.equal(sentFromCellarman(batchOf(first), 'red', cellarman), false);
  });

  it('asks which steps are the Cellarman’s with the recipe the round was scheduled under', () => {
    const asked: string[] = [];
    const batch = batchOf([
      ...first,
      ...attemptStartedAt('gauge', 2, roundStart, {
        route: { from: 'implement', why: 'findings' },
      }),
    ]);
    sentFromCellarman(batch, 'gauge', (stepId, recipe) => {
      asked.push(`${stepId}:${recipe}`);
      return true;
    });
    assert.deepEqual(asked, ['implement:nip']);
  });
});
