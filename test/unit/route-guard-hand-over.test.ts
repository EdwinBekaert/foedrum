// What the Gauger gets when the tests guard refused the Cellarman's attempt and the batch went back
// to it (ADR 0528): the guard's reason and the Cellarman's out doc, which says which tests it wanted
// changed and why. A check that failed sends no out doc, as before (ADR 0128).

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { routeOf } from '../../src/brewers/attempt-plan.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';

const deadlineAt = '2026-10-22T13:00:00.000Z';
const at = '2026-10-15T12:00:00.000Z';
const outDocs: Record<string, string> = { implement: 'implement.md', green: 'green.md' };
const outDocOf = (stepId: string): string | undefined => outDocs[stepId];
const worktree = (stepId: string) => ({
  repo: 'acme/api',
  path: join('/work', `${stepId}-1`),
  branch: `foedrum/12-1/${stepId}-1`,
  commit: 'c'.repeat(40),
});
const guardReason =
  'the guard testsUnchanged: the attempt changed or removed a line of the tests of step gauge, test/add.test.mjs: assert.ok(true);';

/** The batch after `from` ended with `reason` and the Gauger's attempt 2 was sent back by it. */
const handedOver = (from: string, reason: string) => {
  const ref = (stepId: string, attempt: number) => ({ batchId: '12-1', stepId, attempt });
  const events: Event[] = [
    { type: 'batch.ordered', batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt },
    { type: 'batch.recipe_chosen', batchId: '12-1', recipe: 'nip', reason: 'l', source: 'label' },
    { type: 'step.scheduled', ...ref(from, 1), deadlineAt },
    { type: 'step.started', at, ...ref(from, 1), worktree: worktree(from) },
    {
      type: 'step.finished',
      at,
      ...ref(from, 1),
      outcome: { kind: 'failed', retryable: true, reason },
    },
    { type: 'step.scheduled', ...ref('gauge', 2), deadlineAt, route: { from, why: 'failed' } },
  ];
  const batch = fold(events).batches.get('12-1');
  assert.ok(batch !== undefined);
  return routeOf(batch, ref('gauge', 2), outDocOf);
};

describe('the route input of a Gauger round the tests guard sent back (ADR 0528)', () => {
  it("holds the guard's reason and the Cellarman's out doc, in its own worktree", () => {
    const route = handedOver('implement', guardReason);
    assert.deepEqual(route, {
      source: { kind: 'route', step: 'gauge', from: 'implement', why: 'failed' },
      text: `Step implement ended: ${guardReason}`,
      outDoc: {
        path: join('/work', 'implement-1', 'implement.md'),
        root: join('/work', 'implement-1'),
      },
    });
  });

  it('holds no out doc for a check that failed, as before: regression test', () => {
    const reason = 'the check "test" (npm test) failed with exit code 1';
    assert.deepEqual(handedOver('green', reason), {
      source: { kind: 'route', step: 'gauge', from: 'green', why: 'failed' },
      text: `Step green ended: ${reason}`,
    });
  });
});
