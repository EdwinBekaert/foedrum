// The fold keeps an attempt's digests only for an attempt that started and has not finished (ADR 1192a).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { attemptReadEvent, eventBuilders } from '../helpers/events.ts';

const deadlineAt = '2026-10-15T10:00:00.000Z';
const at = '2026-10-15T09:00:30.000Z';
const base = { batchId: 'b1', stepId: 'plan', attempt: 1 };
const session = { id: 's1', agent: 'claude_sub', worktree: 'work/b1/plan' };

const scheduled: Event[] = [
  eventBuilders['batch.ordered']({
    batchId: 'b1',
    order: { issue: 100 },
    routeBy: '2026-12-31T00:00:00.000Z',
  }),
  eventBuilders['step.scheduled']({ ...base, deadlineAt }),
];
const started: Event = eventBuilders['step.started']({ ...base, at, session });
const read: Event = attemptReadEvent({ ...base, at });
const finished: Event = eventBuilders['step.finished']({
  ...base,
  at,
  outcome: { kind: 'cancelled' },
});

describe('fold: an attempt.read (ADR 1192a)', () => {
  it('is kept for an attempt that started', () => {
    assert.doesNotThrow(() => fold([...scheduled, started, read]));
  });

  it('is refused for an attempt that was only scheduled', () => {
    assert.throws(() => fold([...scheduled, read]), {
      name: 'InvalidLogError',
      message: /attempt plan#1 of batch b1 is not started/,
    });
  });

  it('is refused for an attempt that already finished', () => {
    assert.throws(() => fold([...scheduled, started, finished, read]), {
      name: 'InvalidLogError',
      message: /attempt plan#1 of batch b1 is not started/,
    });
  });
});
