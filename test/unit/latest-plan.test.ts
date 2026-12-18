// The plan a batch shows for review is the one its plan step's latest succeeded attempt wrote: a
// walk-through planned again that files no order leaves none, so an earlier attempt's plan is never
// put up for review again. Pure functions on recorded events: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { latestPlan } from '../../src/engine/plan-comment.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import {
  plannedOrder,
  reported,
  WALK_BATCH,
  walkEvents,
  walkTree,
} from '../helpers/stocktake-walk.ts';

const STEP = 'walk-through';
const at = '2026-10-15T12:00:00.000Z';
// Built at run time: a commit is hexadecimal, and a literal of that length reads as a key.
const COMMIT = ['0123456789ab', 'cdef'.repeat(7)].join('');
const sessionId = ['00000000', '0000', '4000', '8000', '000000000007'].join('-');

const done = (more: Record<string, unknown>) => ({
  status: 'done',
  summary: 'Walked',
  assumptions: [],
  ...more,
});

const planned = done({
  subOrders: [plannedOrder('api'), plannedOrder('ui')],
  decisions: [
    { finding: 1, action: 'fix', order: 'api', why: 'one line' },
    { finding: 2, action: 'fix', order: 'ui', why: 'one line' },
  ],
});

const leftAlone = done({
  decisions: [
    { finding: 1, action: 'leave', why: 'one line' },
    { finding: 2, action: 'question', why: 'one line' },
  ],
});

/** The walk-through's `attempt`, scheduled, started and finished succeeded with `output`. */
const walked = (attempt: number, output: unknown, scheduled = true): Event[] => {
  const ref = { batchId: WALK_BATCH, stepId: STEP, attempt };
  return [
    ...(scheduled
      ? [
          eventBuilders['step.scheduled']({
            ...ref,
            deadlineAt: '2026-10-15T13:00:00.000Z',
            retry: true,
          }),
          eventBuilders['step.started']({
            ...ref,
            at,
            session: { id: sessionId, agent: 'claude_sub', worktree: walkTree(STEP) },
            worktree: {
              repo: 'acme/api',
              path: walkTree(STEP),
              branch: `foedrum/${WALK_BATCH}/${STEP}/${attempt}`,
              commit: COMMIT,
            },
          }),
        ]
      : []),
    eventBuilders['step.finished']({
      ...ref,
      outcome: { kind: 'succeeded', output: JSON.parse(JSON.stringify(output)) },
    }),
  ];
};

const findings = [reported('a'), reported('b')];

const batchOf = (events: Event[]) =>
  fold(events).batches.get(WALK_BATCH) ?? assert.fail('the batch is not folded');

describe('the plan a batch shows for review', () => {
  it('is the plan of the latest succeeded attempt of a step, which a later attempt that files no order leaves none of', () => {
    const first = batchOf([...walkEvents(findings), ...walked(1, planned, false)]);
    assert.deepEqual(
      latestPlan(first)?.plan.subOrders.map(({ id }) => id),
      ['api', 'ui'],
    );
    const again = batchOf([
      ...walkEvents(findings),
      ...walked(1, planned, false),
      ...walked(2, leftAlone),
    ]);
    assert.equal(latestPlan(again), undefined);
  });

  it('is the later attempt’s plan when it files orders too', () => {
    const later = done({
      subOrders: [plannedOrder('db')],
      decisions: [
        { finding: 1, action: 'fix', order: 'db', why: 'one line' },
        { finding: 2, action: 'fold', order: 'db', why: 'one line' },
      ],
    });
    const batch = batchOf([
      ...walkEvents(findings),
      ...walked(1, planned, false),
      ...walked(2, later),
    ]);
    assert.deepEqual(
      latestPlan(batch)?.plan.subOrders.map(({ id }) => id),
      ['db'],
    );
    assert.equal(latestPlan(batch)?.attempt, 2);
  });
});
