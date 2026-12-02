// What the row of `foedrum status --watch` says of a batch at a findings stop (ADR 0469, ADR 0491):
// its open findings, numbered, and the line to type, as the row of `foedrum status` says them. Pure:
// the events are folded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { boardRow } from '../../src/cli/status.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { findingsStopEvents } from '../helpers/findings-stop.ts';

const batchId = '100-1';
const now = new Date('2026-10-15T12:00:00.000Z');

const rowOf = (events: readonly Event[]) => {
  const state = fold(events);
  const batch = state.batches.get(batchId);
  assert.ok(batch !== undefined);
  return boardRow(state, batch, now);
};

describe('the row of a batch at a findings stop on the watch board (ADR 0491)', () => {
  it('numbers the open findings', () => {
    assert.match(
      rowOf(findingsStopEvents({ batchId })).message,
      /open findings: 1\. major in src\/a\.ts:3: the poll has no deadline; 2\. minor in src\/b\.ts:9: the helper has a long name/,
    );
  });

  it('says the line to type', () => {
    assert.match(
      rowOf(findingsStopEvents({ batchId })).message,
      /answer: foedrum answer 100 fix <numbers> ignore <numbers>/,
    );
  });

  it('numbers nothing for a stop that offers no answer, as a regression test', () => {
    const events: Event[] = findingsStopEvents({ batchId }).map((event) =>
      event.type === 'batch.stuck'
        ? { ...event, options: event.options.filter((option) => option !== 'answer') }
        : event,
    );
    const { message } = rowOf(events);
    assert.match(message, /blocked at taste \(findings\)/);
    assert.doesNotMatch(message, /open findings|foedrum answer/);
  });
});
