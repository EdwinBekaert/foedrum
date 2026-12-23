// A survivor of a round the batch went on past is no longer alive once a later run of the step
// dropped it, its line gone. Folded events; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { survivorsOfRefusedRounds } from '../../src/engine/mutant-rounds.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { ordered } from '../helpers/lens-events.ts';
import { mutantRecord } from '../helpers/readings.ts';
import { clampSurvivor } from '../helpers/survivor-rounds.ts';

const batchId = '12-1';
const at = '2026-12-22T08:00:00.000Z';

const stays = mutantRecord({
  file: 'src/half.ts',
  line: 3,
  original: 'return n / 2;',
  replacement: 'return n * 2;',
  description: 'double instead',
});

/** Attempt `attempt` of `stepId`, scheduled, started and finished with `end`. */
const ran = (
  stepId: string,
  attempt: number,
  end: Partial<Extract<Event, { type: 'step.finished' }>>,
): Event[] => {
  const ref = { batchId, stepId, attempt };
  return [
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
    eventBuilders['step.started']({ ...ref, at }),
    eventBuilders['step.finished']({ ...ref, at, ...end }),
  ];
};

describe('survivorsOfRefusedRounds, a survivor a later run of the step dropped', () => {
  it('leaves it out and keeps the one whose line stayed', () => {
    const { description: _, verdict: _verdict, durationMs: _ms, ...place } = clampSurvivor;
    const batch = fold([
      ...ordered(batchId, 12, 'pint'),
      ...ran('brett', 1, { mutants: [clampSurvivor, stays] }),
      // The red proof refused the round for killing none, and the batch went on.
      ...ran('red', 1, { wentOn: true }),
      ...ran('brett', 2, { droppedMutants: [place] }),
    ]).batches.get(batchId);
    const step = batch?.steps.get('brett');
    assert.ok(batch !== undefined && step !== undefined);
    assert.deepStrictEqual(survivorsOfRefusedRounds(batch, step, 2), [stays]);
  });

  it('keeps a survivor that only a run after the attempt asked about killed or dropped', () => {
    const { description: _, verdict: _verdict, durationMs: _ms, ...place } = clampSurvivor;
    const batch = fold([
      ...ordered(batchId, 12, 'pint'),
      ...ran('brett', 1, { mutants: [clampSurvivor, stays] }),
      ...ran('red', 1, { wentOn: true }),
      ...ran('brett', 2, {}),
      ...ran('brett', 3, {
        mutants: [{ ...stays, verdict: { kind: 'killed', by: 'halves an odd number' } }],
        droppedMutants: [place],
      }),
    ]).batches.get(batchId);
    const step = batch?.steps.get('brett');
    assert.ok(batch !== undefined && step !== undefined);
    assert.deepStrictEqual(survivorsOfRefusedRounds(batch, step, 2), [clampSurvivor, stays]);
  });
});
