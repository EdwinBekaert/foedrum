// The mutants a `step.finished` holds (ADR 0441): up to a hundred, since an attempt after a Taster's
// round holds the verdicts it kept from the rounds before it beside its own.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Event, type MutantRecord } from '../../src/schemas/events.ts';

const finished = (mutants: readonly MutantRecord[]) =>
  Event.safeParse({
    type: 'step.finished',
    at: '2026-10-15T12:00:00.000Z',
    batchId: '12-1',
    stepId: 'brett',
    attempt: 3,
    outcome: { kind: 'succeeded', output: null },
    mutants,
  });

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
      const parsed = finished(recordsOf(count));
      assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues));
    }
  });

  it('refuses a hundred and one, naming the list', () => {
    const parsed = finished(recordsOf(101));
    assert.equal(parsed.success, false);
    assert.deepStrictEqual(parsed.error?.issues[0]?.path, ['mutants']);
  });
});
