// Which rounds of a Taster's step leave a finding by their mark (`markedOnce`): a finding a later
// round raised again, at the same place by the same lens, is left to that round, whatever words the
// Taster used, so it is filed and listed once (#1434). Pure: events folded into a batch.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { lensRounds, markedOnce } from '../../src/engine/lens-rounds.ts';
import type { TastingFinding } from '../../src/schemas/out-doc.ts';
import { eventBuilders } from '../helpers/events.ts';

const old: TastingFinding = {
  lens: 'diff/correctness',
  file: 'src/old.ts',
  line: 9,
  severity: 'minor',
  why: 'The retry loop sleeps without a jitter',
  introduced: false,
  confidence: 0.5,
};

/** Batch b1's step `taste`, whose rounds approved each with the findings of one of `rounds`. */
const marksOf = (...rounds: TastingFinding[][]): boolean[][] => {
  const events = rounds.flatMap((findings, at) => {
    const ref = { batchId: 'b1', stepId: 'taste', attempt: at + 1 };
    return [
      eventBuilders['step.scheduled'](ref),
      eventBuilders['step.started'](ref),
      eventBuilders['step.finished']({
        ...ref,
        outcome: {
          kind: 'succeeded',
          output: {
            status: 'done',
            summary: 'Tasted',
            assumptions: [],
            verdict: 'approve',
            findings: JSON.parse(JSON.stringify(findings)),
          },
        },
      }),
    ];
  });
  const state = fold([eventBuilders['batch.ordered']({ batchId: 'b1' }), ...events]);
  const batch = state.batches.get('b1');
  assert.ok(batch !== undefined);
  return markedOnce(lensRounds(batch, 'taste'));
};

describe('markedOnce: a finding raised again in a later round', () => {
  it('is left to the later round when its words changed', () => {
    const reworded = { ...old, why: 'The retry loop has no jitter in its sleep' };
    assert.deepEqual(marksOf([old], [reworded]), [[false], [true]]);
  });

  it('is left to the later round when only its severity changed', () => {
    assert.deepEqual(marksOf([old], [{ ...old, severity: 'major' }]), [[false], [true]]);
  });

  it('is a finding of its own when another lens raised it at the place', () => {
    assert.deepEqual(marksOf([old], [{ ...old, lens: 'diff/security' }]), [[true], [true]]);
  });

  it('is a finding of its own when it names another file', () => {
    assert.deepEqual(marksOf([old], [{ ...old, file: 'src/other.ts' }]), [[true], [true]]);
  });

  it('is a finding of its own when it names another line of the file', () => {
    assert.deepEqual(marksOf([old], [{ ...old, line: 10 }]), [[true], [true]]);
  });
});
