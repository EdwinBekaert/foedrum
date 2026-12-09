// What commandLines does with an event type or a resume action it has no case for: it throws
// instead of printing nothing, as the `never` checks of its switches say at compile time (#1680).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { commandLines } from '../../src/cli/serve-lines.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';

const state = fold([
  eventBuilders['batch.ordered']({
    batchId: '12-1',
    order: { issue: 12 },
    routeBy: '2026-10-17T12:00:00.000Z',
  }),
]);

describe('commandLines of what it has no case for', () => {
  it('throws for an event of a type it does not know', () => {
    const unknown = { ...eventBuilders['batch.on_tap']({ batchId: '12-1' }), type: 'batch.bogus' };
    assert.throws(
      () => commandLines(state, [unknown as unknown as Event]),
      /Unhandled event .*batch\.bogus/,
    );
  });

  it('throws for a resume of an action it does not know', () => {
    const unknown = { ...eventBuilders['batch.resumed']({ batchId: '12-1' }), action: 'bogus' };
    assert.throws(
      () => commandLines(state, [unknown as unknown as Event]),
      /Unhandled action "bogus"/,
    );
  });
});
