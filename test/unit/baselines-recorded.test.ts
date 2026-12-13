// The baseline runs of a Brett attempt on its `step.finished` (#1816): the unmutated run of each set
// of test files is the engine's work too, so the event keeps how long each took, as it keeps each
// mutant's, and the fold keeps them on the attempt.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { Event, type MutantRecord } from '../../src/schemas/events.ts';
import { MOST_MUTANTS } from '../../src/schemas/out-doc.ts';
import { baselineRecord, baselinesOf, withBaselines } from '../helpers/baselines.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { mutantRecord } from '../helpers/readings.ts';

const at = '2026-10-15T12:00:00.000Z';
const ref = { batchId: '12-1', stepId: 'brett', attempt: 1 };

/** The `step.finished` of Brett's attempt, with `baselines` when they are given. */
const finishedWith = (
  baselines?: readonly { durationMs: number }[],
  mutants: MutantRecord[] = [mutantRecord({ durationMs: 20_000 })],
) => {
  const fields = {
    ...ref,
    at,
    outcome: { kind: 'succeeded', output: null },
    mutants,
  } as const;
  return eventBuilders['step.finished'](
    baselines === undefined ? fields : withBaselines(fields, baselines),
  );
};

const running: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: at }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'taste', reason: 'label' }),
  eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
  eventBuilders['step.started']({ ...ref, at }),
];

/** The folded attempt of Brett's step after `events`. */
const attemptAfter = (...events: Event[]) =>
  fold([...running, ...events])
    .batches.get('12-1')
    ?.steps.get('brett')
    ?.attempts.get(1);

describe('the baselines of a step.finished (#1816)', () => {
  it("keeps a baseline run's time as a whole number of milliseconds, from zero", () => {
    for (const durationMs of [0, 60_000]) {
      const parsed = Event.safeParse(finishedWith([baselineRecord(durationMs)]));
      assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues));
    }
    for (const durationMs of [-1, 1.5]) {
      const parsed = Event.safeParse(finishedWith([baselineRecord(durationMs)]));
      assert.equal(parsed.success, false, `${durationMs} ms`);
    }
  });

  // A round runs one baseline for each set of test files a valid mutant names, and holds at most
  // MOST_MUTANTS mutants, so no round has more baselines than that.
  it('holds a baseline for each mutant a round proposes, and refuses one more', () => {
    const records = (count: number) =>
      Array.from({ length: count }, (_, index) => baselineRecord(1_000 * (index + 1)));
    const atCap = Event.safeParse(finishedWith(records(MOST_MUTANTS)));
    assert.equal(atCap.success, true, JSON.stringify(atCap.error?.issues));
    const past = Event.safeParse(finishedWith(records(MOST_MUTANTS + 1)));
    assert.equal(past.success, false);
    assert.deepStrictEqual(past.error?.issues[0]?.path, ['baselines']);
  });

  it('refuses a field of a baseline that is not its time', () => {
    const named = { ...baselineRecord(1_000), files: 'test/a.test.ts' };
    const parsed = Event.safeParse(finishedWith([named]));
    assert.equal(parsed.success, false);
    // A parse that refuses everything is not an answer: the same record, as it should be, parses.
    assert.equal(Event.safeParse(finishedWith([baselineRecord(1_000)])).success, true);
  });

  it('reads a step.finished written before baselines were recorded, which holds none (regression test)', () => {
    const parsed = Event.safeParse(finishedWith());
    assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues));
    assert.equal(baselinesOf(parsed.data), undefined);
  });
});

describe('the baselines of a folded attempt (#1816)', () => {
  it('keeps the baseline runs the step.finished recorded, in the order they ran', () => {
    const baselines = [baselineRecord(60_000), baselineRecord(30_000)];
    const attempt = attemptAfter(finishedWith(baselines));
    assert.equal(attempt?.phase, 'finished');
    assert.deepStrictEqual(baselinesOf(attempt), baselines);
  });

  it('keeps them beside the mutants it recorded', () => {
    const mutants = [mutantRecord({ line: 1, durationMs: 20_000 }), mutantRecord({ line: 2 })];
    const attempt = attemptAfter(finishedWith([baselineRecord(60_000)], mutants));
    assert.equal(attempt?.phase === 'finished' && attempt.mutants?.length, 2);
    assert.deepStrictEqual(baselinesOf(attempt), [baselineRecord(60_000)]);
  });

  it('folds an old log, whose step.finished holds no baselines, to an attempt with none (regression test)', () => {
    const attempt = attemptAfter(finishedWith());
    assert.equal(attempt?.phase, 'finished');
    assert.equal(attempt !== undefined && 'baselines' in attempt, false);
    assert.equal(attempt?.phase === 'finished' && attempt.mutants?.length, 1);
  });
});
