// The mutants a `step.finished` holds: up to a hundred, since an attempt after a Taster's
// round holds the verdicts it kept from the rounds before it beside its own.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Event, type MutantPlace, type MutantRecord } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';

/**
 * How the schema reads a Brett attempt's `step.finished` that holds `mutants`, and the dropped
 * places when given.
 */
const parsedWith = (mutants: MutantRecord[], droppedMutants?: MutantPlace[]) =>
  Event.safeParse(
    eventBuilders['step.finished']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: '12-1',
      stepId: 'brett',
      attempt: 3,
      outcome: { kind: 'succeeded', output: null },
      mutants,
      ...(droppedMutants === undefined ? {} : { droppedMutants }),
    }),
  );

const placesOf = (count: number): MutantPlace[] =>
  Array.from({ length: count }, (_, index) => ({ file: 'src/add.mjs', line: index + 1 }));

const recordsOf = (count: number): MutantRecord[] =>
  Array.from({ length: count }, (_, index) => ({
    file: 'src/add.mjs',
    line: index + 1,
    description: `mutant on line ${index + 1}`,
    verdict: { kind: 'survived' },
    durationMs: 0,
    keptFrom: 1,
  }));

describe('step.finished mutants (ADR 0441)', () => {
  it('holds more than the five of one round, up to a hundred, each with the round that decided it', () => {
    for (const count of [6, 100]) {
      const parsed = parsedWith(recordsOf(count));
      assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues));
    }
  });

  it('refuses a hundred and one, naming the list', () => {
    const parsed = parsedWith(recordsOf(101));
    assert.equal(parsed.success, false);
    assert.deepStrictEqual(parsed.error?.issues[0]?.path, ['mutants']);
  });

  it('holds the places of up to a hundred dropped mutants', () => {
    const parsed = parsedWith(recordsOf(1), placesOf(100));
    assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues));
  });

  it('refuses the places of a hundred and one dropped mutants, naming the list', () => {
    const parsed = parsedWith(recordsOf(1), placesOf(101));
    assert.equal(parsed.success, false);
    assert.deepStrictEqual(parsed.error?.issues[0]?.path, ['droppedMutants']);
  });
});
