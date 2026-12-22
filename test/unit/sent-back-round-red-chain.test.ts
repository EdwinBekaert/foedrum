// What a round the red proof sent back keeps of the round red refused beyond its sender (#1937):
// the survivors the mutant step left, and whether the round started on code. Red commits nothing, so
// the round red sent back starts where the round red refused ended, with no code of another step
// between.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { startedOnCode, survivorsSentBack } from '../../src/checks/step-commits.ts';
import type { Event, MutantRecord } from '../../src/schemas/events.ts';
import { ran } from '../helpers/brett-round-events.ts';
import { eventBuilders } from '../helpers/events.ts';
import {
  attemptStartedAt,
  gaugeSentBack,
  redFailedAt,
  retryStartedAt,
  tipOf,
} from '../helpers/gauge-attempts.ts';
import { batchOf } from '../helpers/rewind-events.ts';

const base = 'a'.repeat(40);
const codeStart = 'f'.repeat(40);
const lateCodeStart = 'e'.repeat(40);
const refusal = 'no test fails, so none shows the behaviour missing';

const survivor: MutantRecord = {
  file: 'src/add.mjs',
  line: 1,
  description: 'add subtracts',
  original: 'export const add = (a, b) => a + b;',
  replacement: 'export const add = (a, b) => a - b;',
  verdict: { kind: 'survived' },
  durationMs: 0,
};

const first = attemptStartedAt('gauge', 1, base, {
  output: { tests: ['adds two numbers'], regressionTests: [] },
});
const refused = (attempt: number): Event[] => redFailedAt(attempt, refusal);
/** Brett's attempt, which tested the first round and left a survivor. */
const brettFound: Event[] = ran(
  'brett',
  1,
  { kind: 'failed', retryable: false, reason: 'blocked (findings): a mutant survived' },
  { commit: tipOf(1), mutants: [survivor] },
);

describe('survivorsSentBack for a round the red proof sent back (#1937)', () => {
  const afterMutants = (...rest: Event[]) =>
    batchOf([
      ...first,
      ...brettFound,
      ...gaugeSentBack(2, 'brett', 'findings', tipOf(1)),
      ...refused(1),
      ...rest,
    ]);

  it("holds the survivors of the mutant step that sent the round red refused, which the red step's round answers too", () => {
    const batch = afterMutants(...gaugeSentBack(3, 'red', 'failed', tipOf(2)));
    assert.deepEqual(survivorsSentBack(batch, 'gauge', 'red'), [survivor]);
  });

  it('follows a chain of red failures back to the round the mutant step sent', () => {
    const batch = afterMutants(
      ...gaugeSentBack(3, 'red', 'failed', tipOf(2)),
      ...refused(2),
      ...gaugeSentBack(4, 'red', 'failed', tipOf(3)),
    );
    assert.deepEqual(survivorsSentBack(batch, 'gauge', 'red'), [survivor]);
  });

  it('follows the retry of a round red sent back to the round the mutant step sent', () => {
    const batch = afterMutants(
      ...gaugeSentBack(3, 'red', 'failed', tipOf(2)),
      ...retryStartedAt(4, tipOf(2)),
    );
    assert.deepEqual(survivorsSentBack(batch, 'gauge', 'red'), [survivor]);
  });

  it('holds the survivors of the round the mutant step sent itself', () => {
    assert.deepEqual(survivorsSentBack(afterMutants(), 'gauge', 'red'), [survivor]);
  });

  it('holds none for a round red sent back after a round no route scheduled: regression test', () => {
    const batch = batchOf([
      ...first,
      ...brettFound,
      ...attemptStartedAt('gauge', 2, tipOf(1)),
      ...refused(1),
      ...gaugeSentBack(3, 'red', 'failed', tipOf(2)),
    ]);
    assert.deepEqual(survivorsSentBack(batch, 'gauge', 'red'), []);
  });

  it('holds none for a round red sent back when no red step is given: regression test', () => {
    const batch = afterMutants(...gaugeSentBack(3, 'red', 'failed', tipOf(2)));
    assert.deepEqual(survivorsSentBack(batch, 'gauge'), []);
  });

  it("holds none for a round red sent back after a Taster's findings route: regression test", () => {
    const batch = batchOf([
      ...first,
      ...brettFound,
      ...gaugeSentBack(2, 'taste-tests', 'findings', tipOf(1)),
      ...refused(1),
      ...gaugeSentBack(3, 'red', 'failed', tipOf(2)),
    ]);
    assert.deepEqual(survivorsSentBack(batch, 'gauge', 'red'), []);
  });
});

describe('startedOnCode for a round the red proof sent back (#1937)', () => {
  /** The batch the rounds of `startedOnCode` come from: a round `from` sent back, refused by red. */
  const sentBy = (start: string) =>
    batchOf([
      ...first,
      ...gaugeSentBack(2, 'implement', 'findings', start),
      ...refused(1),
      ...gaugeSentBack(3, 'red', 'failed', tipOf(2)),
    ]);
  const rounds = (start: string) => [
    { from: base, to: tipOf(1) },
    { from: start, to: tipOf(2) },
    { from: tipOf(2), to: tipOf(3) },
  ];

  it('is true when the round red refused started on code, which still lies under the round after it', () => {
    // No range starts where the round red sent back started, so only the chain finds a round.
    const without = rounds(codeStart).filter(({ from }) => from !== tipOf(2));
    assert.equal(startedOnCode(sentBy(codeStart), 'gauge', without, tipOf(2), 'red'), true);
  });

  it('is false when no round of the chain started on code', () => {
    assert.equal(
      startedOnCode(sentBy(tipOf(1)), 'gauge', rounds(tipOf(1)), tipOf(2), 'red'),
      false,
    );
  });

  it('counts a Gauger round that directly follows a round on code as on code', () => {
    // No red step is given, so only that the round follows one on code can make it count.
    assert.equal(startedOnCode(sentBy(codeStart), 'gauge', rounds(codeStart), tipOf(2)), true);
  });

  it('is true when the round itself started on code', () => {
    const batch = batchOf([...first, ...gaugeSentBack(2, 'implement', 'findings', codeStart)]);
    const two = [
      { from: base, to: tipOf(1) },
      { from: codeStart, to: tipOf(2) },
    ];
    assert.equal(startedOnCode(batch, 'gauge', two, codeStart, 'red'), true);
  });

  it('is false for a first round, which has no round before it', () => {
    const batch = batchOf(first);
    assert.equal(startedOnCode(batch, 'gauge', [{ from: base, to: tipOf(1) }], base, 'red'), false);
  });

  it('follows a chain of red failures back to the round that started on code', () => {
    const batch = batchOf([
      ...first,
      ...gaugeSentBack(2, 'implement', 'findings', codeStart),
      ...refused(1),
      ...gaugeSentBack(3, 'red', 'failed', tipOf(2)),
      ...refused(2),
      ...gaugeSentBack(4, 'red', 'failed', tipOf(3)),
    ]);
    // No range starts where the latest round red sent back started, so only the chain finds one.
    assert.equal(startedOnCode(batch, 'gauge', rounds(codeStart), tipOf(3), 'red'), true);
  });

  it('judges two rounds that leave a gap by themselves when the step is not in the batch', () => {
    const two = [
      { from: base, to: tipOf(1) },
      { from: codeStart, to: tipOf(2) },
    ];
    assert.equal(startedOnCode(batchOf([]), 'gauge', two, codeStart, 'red'), true);
  });

  it('judges two rounds that leave a gap by themselves when the step has no success yet', () => {
    const scheduled = eventBuilders['step.scheduled']({
      batchId: '12-1',
      stepId: 'gauge',
      attempt: 1,
      deadlineAt: '2026-10-18T12:30:00.000Z',
    });
    const two = [
      { from: base, to: tipOf(1) },
      { from: codeStart, to: tipOf(2) },
    ];
    assert.equal(startedOnCode(batchOf([scheduled]), 'gauge', two, codeStart, 'red'), true);
  });

  it('counts a round red sent back as on code when the round red refused directly follows a round on code', () => {
    // Round 2 started on code, round 3 follows it and a Taster sent it; red sent round 4 back.
    const batch = batchOf([
      ...first,
      ...gaugeSentBack(2, 'implement', 'findings', lateCodeStart),
      ...gaugeSentBack(3, 'taste-tests', 'findings', tipOf(2)),
      ...refused(1),
      ...gaugeSentBack(4, 'red', 'failed', tipOf(3)),
    ]);
    const all = [
      { from: base, to: tipOf(1) },
      { from: lateCodeStart, to: tipOf(2) },
      { from: tipOf(2), to: tipOf(3) },
      { from: tipOf(3), to: tipOf(4) },
    ];
    assert.equal(startedOnCode(batch, 'gauge', all, tipOf(3), 'red'), true);
  });
});

describe('startedOnCode for a round that follows a round on code (#2124)', () => {
  it('counts each later Gauger round as on code, not only the one right after the code', () => {
    const batch = batchOf([
      ...first,
      ...gaugeSentBack(2, 'implement', 'findings', codeStart),
      ...gaugeSentBack(3, 'taste-tests', 'findings', tipOf(2)),
      ...gaugeSentBack(4, 'taste-tests', 'findings', tipOf(3)),
    ]);
    const all = [
      { from: base, to: tipOf(1) },
      { from: codeStart, to: tipOf(2) },
      { from: tipOf(2), to: tipOf(3) },
      { from: tipOf(3), to: tipOf(4) },
    ];
    assert.equal(startedOnCode(batch, 'gauge', all, tipOf(3), 'red'), true);
  });

  it('does not count a round as on code when no code lies before the round it follows', () => {
    const batch = batchOf([...first, ...gaugeSentBack(2, 'taste-tests', 'findings', tipOf(1))]);
    const two = [
      { from: base, to: tipOf(1) },
      { from: tipOf(1), to: tipOf(2) },
    ];
    assert.equal(startedOnCode(batch, 'gauge', two, tipOf(1), 'red'), false);
  });
});
