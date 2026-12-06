// What a step is told of a merge it must conclude, by whether it is the Blender (#1402, ADR 1402):
// the batch first met the Blender along a route, as it passes it over in the normal order, and a
// Blender has no Gauger to hand a test to.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { keptMergeInput, metByRoute } from '../../src/brewers/attempt-plan.ts';
import type { Attempt, Batch } from '../../src/engine/fold.ts';
import type { ScheduleRoute } from '../../src/schemas/events.ts';
import type { MergeResult } from '../../src/schemas/store.ts';

const tip = 'e'.repeat(40);
const merge: MergeResult = {
  base: tip,
  kept: { files: [{ path: 'src/a.ts', status: 'both modified' }], more: 0 },
};
const route: ScheduleRoute = { from: 'green', why: 'failed', cause: { kind: 'conflict', tip } };

const attempt = (number: number, sent?: ScheduleRoute): Attempt => ({
  phase: 'finished',
  attempt: number,
  startedAt: '2026-10-15T12:00:00.000Z',
  finishedAt: '2026-10-15T12:00:00.000Z',
  deadlineAt: '2026-10-15T13:00:00.000Z',
  outcome: { kind: 'succeeded', output: null },
  ...(sent === undefined ? {} : { route: sent }),
});

/** A batch whose steps have these attempts, by step id. */
const batchOf = (steps: Record<string, readonly Attempt[]>): Batch => ({
  id: '12-1',
  issue: 12,
  lane: { kind: 'brewing' },
  rewinds: [],
  steps: new Map(
    Object.entries(steps).map(([id, attempts]) => [
      id,
      { id, inputs: [], attempts: new Map(attempts.map((each) => [each.attempt, each])) },
    ]),
  ),
});

describe('metByRoute: a step the batch first met along a route (#1402)', () => {
  const batch = batchOf({
    implement: [attempt(1), attempt(2, route)],
    blend: [attempt(1, route), attempt(2, route)],
  });

  it('is true of a step whose first attempt a route scheduled, whatever its later ones', () => {
    assert.equal(metByRoute(batch, 'blend'), true);
  });

  it('is false of a step that ran in the normal order first, though a route sent it back later', () => {
    assert.equal(metByRoute(batch, 'implement'), false);
  });

  it('is false of a step the batch has not met', () => {
    assert.equal(metByRoute(batch, 'taste'), false);
  });
});

describe('keptMergeInput: what a resumed session is told of its merge (#1402)', () => {
  const text = (blends?: boolean) =>
    keptMergeInput(merge, 'main', 'blend', blends)?.text ?? 'no input';

  it('tells the Blender to conclude the merge, with a test file in it, and no Gauger to hand a test to', () => {
    assert.match(text(true), /Resolve each file, git add it, and git commit/);
    assert.match(text(true), /a test file included/);
    assert.doesNotMatch(text(true), /Gauger/);
  });

  it("tells any other step what it always told it: only a test the batch's own change breaks goes to the Gauger", () => {
    assert.match(text(false), /only a test the batch's own change breaks goes to the Gauger/);
    assert.equal(text(undefined), text(false));
  });
});
