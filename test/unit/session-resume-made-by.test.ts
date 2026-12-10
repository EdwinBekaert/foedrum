// The attempt whose branch an attempt ran on, read from plain events (ADR 0478): its own,
// the one a resumed attempt continues, or the attempt itself when the batch holds no worktree for it.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { madeBy } from '../../src/engine/session-resume.ts';
import type { Event } from '../../src/schemas/events.ts';
import { attemptEvents } from '../helpers/attempt-events.ts';
import { eventBuilders } from '../helpers/events.ts';

const at = '2026-10-15T12:00:00.000Z';
const implement = (attempt: number) => ({ batchId: '12-1', stepId: 'implement', attempt });
const ordered = eventBuilders['batch.ordered']({
  batchId: '12-1',
  order: { issue: 1 },
  routeBy: '2026-10-22T13:00:00.000Z',
});
const session = '0f8fad5b-d9cb-469f-a165-708677289501';

/** implement#1 ran a session of its own; implement#2 resumed it, with no worktree of its own. */
const resumed: Event[] = [
  ...attemptEvents('implement', 1).map((event) =>
    event.type === 'step.started'
      ? { ...event, session: { id: session, agent: 'claude_sub', worktree: 'w' } }
      : event,
  ),
  ...attemptEvents('implement', 2, undefined, false),
  eventBuilders['step.started']({
    at,
    ...implement(2),
    session: { id: session, agent: 'claude_sub', resumes: session, worktree: 'w' },
  }),
];

describe('madeBy', () => {
  const batch = fold([ordered, ...resumed]).batches.get('12-1');

  it('gives a resumed attempt the attempt whose session it continues', () => {
    assert.deepStrictEqual(madeBy(batch, implement(2)), implement(1));
  });

  it('gives an attempt that made its own worktree itself, and keeps the rest of the reference', () => {
    assert.deepStrictEqual(madeBy(batch, implement(1)), implement(1));
  });

  it('gives the attempt itself when its start recorded no worktree and resumed no session', () => {
    const bare = fold([
      ordered,
      ...attemptEvents('implement', 3, undefined, false),
      eventBuilders['step.started']({ at, ...implement(3) }),
    ]).batches.get('12-1');
    assert.deepStrictEqual(madeBy(bare, implement(3)), implement(3));
  });

  it('gives the attempt itself when the batch has no such attempt, step or batch', () => {
    assert.deepStrictEqual(madeBy(batch, implement(9)), implement(9));
    assert.deepStrictEqual(madeBy(batch, { ...implement(2), stepId: 'plan' }), {
      ...implement(2),
      stepId: 'plan',
    });
    assert.deepStrictEqual(madeBy(undefined, implement(2)), implement(2));
  });
});
