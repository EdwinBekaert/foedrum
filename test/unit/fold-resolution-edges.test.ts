// Where a stop's resolution is a person's approval, or has no step to be judged by (ADR 1308b): a
// resolution that goes to no step, a stop with no step, and a stop still open when a step succeeds.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import type { Event, StuckReason } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { blocked, ordered, ran, retried, stuck } from '../helpers/stop-events.ts';

const routing: StuckReason = { kind: 'routing', deadlineAt: '2026-10-15T12:00:00.000Z' };

const resolutionOf = (events: readonly Event[]) =>
  fold([...events]).batches.get('b1')?.stops?.[0]?.resolution;

describe('the resolution of a stop a person approved, and of one with no step to judge it by (ADR 1308b)', () => {
  it('records the approval of a plan as the resolution of its plan-review stop', () => {
    const review = stuck({ kind: 'plan_review', stepId: 'plan', attempt: 1 });
    const approved = eventBuilders['batch.approved']({
      batchId: 'b1',
      by: 'alice',
      via: 'comment',
    });
    assert.deepEqual(resolutionOf([ordered(), review, approved]), {
      command: 'approve',
      by: 'alice',
      via: 'comment',
    });
  });

  it('leaves a skip with no result when a step succeeds after it', () => {
    const skipped = eventBuilders['batch.resumed']({
      batchId: 'b1',
      by: 'alice',
      via: 'comment',
      action: 'skip',
    });
    const events = [ordered(), stuck(blocked('the tests fail')), skipped, ...ran('implement', 2)];
    assert.deepEqual(resolutionOf(events), { command: 'skip', by: 'alice', via: 'comment' });
  });

  it('leaves a stop that is still open with no resolution when a step succeeds', () => {
    const events = [ordered(), stuck(blocked('the tests fail')), ...ran('implement', 2)];
    assert.equal(resolutionOf(events), undefined);
  });

  it('leaves a retry of a stop with no step with no result, when the batch stops again', () => {
    const events = [ordered(), stuck(routing), retried(), stuck(routing)];
    assert.deepEqual(resolutionOf(events), { command: 'retry', by: 'ada', via: 'terminal' });
  });

  it('leaves a retry of a stop with no step with no result, when a step succeeds', () => {
    const events = [ordered(), stuck(routing), retried(), ...ran('implement', 1)];
    assert.deepEqual(resolutionOf(events), { command: 'retry', by: 'ada', via: 'terminal' });
  });
});
