// What the retry that follows a guard hand-over is told (ADR 0552, ADR 0248): the Gauger's round in
// between, as an input of its own, and the refused attempt's reason as the hand-over's, not as lines
// to restore. Any other retry keeps the input it had.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { handBackInputOf, retryInputOf } from '../../src/brewers/attempt-retries.ts';
import type { Event, ScheduleRoute } from '../../src/schemas/events.ts';
import {
  failedBrewerAttempt,
  guardRefusedAttempt,
  guardRefusedOutcome,
  retriedAttempt,
  roundRef,
  scheduledAttempt,
  startedAttempt,
  succeededAttempt,
  succeededWithOutput,
} from '../helpers/commit-round-events.ts';
import { inOrder, roundBatchOf } from '../helpers/round-batch.ts';

const START = 'c'.repeat(40);
const FIRST_TIP = 'a'.repeat(40);
const SECOND_TIP = 'b'.repeat(40);
const MIDDLE_TIP = 'd'.repeat(40);
const tasteRoute: ScheduleRoute = { from: 'taste', why: 'findings' };
const handOver: ScheduleRoute = { from: 'implement', why: 'failed' };

const retry = (attempt: number) => roundRef('implement', attempt);

/** The batch of `events`, which happened in the order given. */
const batchOf = (events: Event[]) => roundBatchOf(inOrder(events));

/** The Gauger's round `attempt`, sent by the refusal of `implement`, which committed `tip`. */
const gaugerRound = (attempt: number, tip: string, summary: string): Event[] => [
  scheduledAttempt('gauge', attempt, handOver),
  startedAttempt('gauge', attempt, START),
  succeededWithOutput('gauge', attempt, tip, { status: 'done', summary }),
];

/** The Cellarman's round, refused by the guard under a route, then the Gauger's, then its retry. */
const handedBack: Event[] = [
  scheduledAttempt('implement', 1, tasteRoute),
  startedAttempt('implement', 1, START),
  guardRefusedAttempt('implement', 1),
  ...gaugerRound(1, FIRST_TIP, 'Moved two serveReady calls to checkout.path'),
  retriedAttempt('implement', 2),
];

/** The hand-back retry refused by the guard again, which a pass does not hand over twice: a plain retry follows. */
const refusedAgain: Event[] = [
  ...handedBack,
  startedAttempt('implement', 2, START),
  guardRefusedAttempt('implement', 2),
  retriedAttempt('implement', 3),
];

describe('handBackInputOf: what the retry after a guard hand-over is told of the Gauger (ADR 0552)', () => {
  it("names the Gauger's round, its commit and its out doc's summary", () => {
    const text = handBackInputOf(batchOf(handedBack), retry(2))?.text ?? '';
    assert.match(text, /gauge#1/);
    assert.ok(text.includes(FIRST_TIP), text);
    assert.ok(text.includes('Moved two serveReady calls to checkout.path'), text);
  });

  it("says the lines the refusal named are now the Gauger's, and that the retry keeps them", () => {
    const text = handBackInputOf(batchOf(handedBack), retry(2))?.text ?? '';
    assert.match(text, /now the Gauger's/);
    assert.match(text, /as they are/);
  });

  it("names the Gauger round of the latest hand-over when the step's round was handed over before", () => {
    // The first hand-over's retry succeeded; a later round of the step was refused and handed over again.
    const batch = batchOf([
      scheduledAttempt('implement', 1, tasteRoute),
      startedAttempt('implement', 1, START),
      guardRefusedAttempt('implement', 1),
      ...gaugerRound(1, FIRST_TIP, 'First pass summary'),
      retriedAttempt('implement', 2),
      startedAttempt('implement', 2, START),
      succeededAttempt('implement', 2, MIDDLE_TIP),
      scheduledAttempt('implement', 3, tasteRoute),
      startedAttempt('implement', 3, START),
      guardRefusedAttempt('implement', 3),
      ...gaugerRound(2, SECOND_TIP, 'Second pass summary'),
      retriedAttempt('implement', 4),
    ]);
    const text = handBackInputOf(batch, retry(4))?.text ?? '';
    assert.match(text, /gauge#2/);
    assert.ok(text.includes(SECOND_TIP), text);
    assert.ok(text.includes('Second pass summary'), text);
    assert.ok(!text.includes(FIRST_TIP), text);
    assert.ok(!text.includes('First pass summary'), text);
  });

  it('gives none to the retry of the hand-back retry that the guard refused again, with no Gauger round after it', () => {
    // A second refusal in a pass is not handed over: implement#3 is a plain retry of implement#2, and
    // gauge#1 came before the attempt it follows.
    assert.equal(handBackInputOf(batchOf(refusedAgain), retry(3)), undefined);
  });
});

describe('retryInputOf: the reason of the attempt a Gauger took over (ADR 0552)', () => {
  it("keeps the refused attempt's reason, marked as the reason for the hand-over", () => {
    const input = retryInputOf(batchOf(handedBack), retry(2));
    assert.ok(input !== undefined);
    assert.equal(input.name, 'retry');
    assert.deepEqual(input.source, { kind: 'retry', step: 'implement', attempt: 1 });
    assert.ok(input.text.includes(guardRefusedOutcome.reason), input.text);
    assert.match(input.text, /hand-?over|handed over/i);
  });

  it('no longer reads as an attempt that failed, whose lines the retry restores', () => {
    const text = retryInputOf(batchOf(handedBack), retry(2))?.text ?? '';
    assert.doesNotMatch(text, /^The attempt before this one, implement#1, failed: /);
    assert.ok(text.includes(guardRefusedOutcome.reason), text);
  });
});

describe('retryInputOf: a retry no Gauger round came before is told as before (ADR 0248)', () => {
  it('gives a plain retry after a failed attempt only the old retry input: regression test', () => {
    const batch = batchOf([
      scheduledAttempt('implement', 1),
      startedAttempt('implement', 1, START),
      failedBrewerAttempt('implement', 1),
      retriedAttempt('implement', 2),
    ]);
    assert.deepEqual(retryInputOf(batch, retry(2)), {
      name: 'retry',
      source: { kind: 'retry', step: 'implement', attempt: 1 },
      text: 'The attempt before this one, implement#1, failed: ran out of turns',
    });
  });

  it("gives a retry of a refused attempt, with no Gauger round between, the refusal's reason as before: regression test", () => {
    const batch = batchOf([
      scheduledAttempt('implement', 1, tasteRoute),
      startedAttempt('implement', 1, START),
      guardRefusedAttempt('implement', 1),
      retriedAttempt('implement', 2),
    ]);
    assert.deepEqual(retryInputOf(batch, retry(2)), {
      name: 'retry',
      source: { kind: 'retry', step: 'implement', attempt: 1 },
      text: `The attempt before this one, implement#1, failed: ${guardRefusedOutcome.reason}`,
    });
  });

  it("gives the retry of a second refusal, whose Gauger round came before the attempt, the refusal's reason as before: regression test", () => {
    assert.deepEqual(retryInputOf(batchOf(refusedAgain), retry(3)), {
      name: 'retry',
      source: { kind: 'retry', step: 'implement', attempt: 2 },
      text: `The attempt before this one, implement#2, failed: ${guardRefusedOutcome.reason}`,
    });
  });
});
