// What the Gauger gets when the tests guard refused the Cellarman's attempt and the batch went back
// to it (ADR 0528): the guard's reason and the Cellarman's out doc, which says which tests it wanted
// changed and why. A check that failed sends no out doc.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { routeOf } from '../../src/brewers/attempt-routes.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { orderedBatch, startedIn } from '../helpers/guard-attempts.ts';
import { deadlineAt } from '../helpers/rewind-events.ts';

const outDocs: Record<string, string> = { implement: 'implement.md', green: 'green.md' };
const outDocOf = (stepId: string): string | undefined => outDocs[stepId];
const guardReason =
  'the guard testsUnchanged: the attempt changed or removed a line of the tests of step gauge, test/add.test.mjs: assert.ok(true);';

/** The batch after `from` ended with `reason` and the Gauger's attempt 2 was sent back by it. */
const handedOver = (from: string, reason: string) => {
  const ref = (stepId: string, attempt: number) => ({ batchId: '12-1', stepId, attempt });
  const events: Event[] = [
    ...orderedBatch,
    ...startedIn(from, join('/work', `${from}-1`), 'c'.repeat(40)),
    eventBuilders['step.finished']({
      at: '2026-10-15T12:00:00.000Z',
      ...ref(from, 1),
      outcome: { kind: 'failed', retryable: true, reason },
    }),
    eventBuilders['step.scheduled']({
      ...ref('gauge', 2),
      deadlineAt,
      route: { from, why: 'failed' },
    }),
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
