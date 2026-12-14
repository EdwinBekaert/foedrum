// What makes a round the Gauger's round of a guard hand-over, for the retry's inputs (ADR 0552):
// each condition rejects on its own, a summary that looks like a secret is left out, and a long one
// is cut.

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
const TIP = 'a'.repeat(40);
const tasteRoute: ScheduleRoute = { from: 'taste', why: 'findings' };
const handOver: ScheduleRoute = { from: 'implement', why: 'failed' };
const retry = roundRef('implement', 2);

const gaugerRound = (route: ScheduleRoute, finish: Event): Event[] => [
  scheduledAttempt('gauge', 1, route),
  startedAttempt('gauge', 1, START),
  finish,
];

const done = (summary: string) => succeededWithOutput('gauge', 1, TIP, { status: 'done', summary });

/** implement#1 refused by the guard, then `between`, then implement#2 as its retry. */
const afterRefusal = (between: Event[]) =>
  roundBatchOf(
    inOrder([
      scheduledAttempt('implement', 1, tasteRoute),
      startedAttempt('implement', 1, START),
      guardRefusedAttempt('implement', 1),
      ...between,
      retriedAttempt('implement', 2),
    ]),
  );

/** The old input of a retry of a refused attempt, which no Gauger's round changed. */
const oldInput = {
  name: 'retry',
  source: { kind: 'retry', step: 'implement', attempt: 1 },
  text: `The attempt before this one, implement#1, failed: ${guardRefusedOutcome.reason}`,
};

describe('the Gauger round a retry is told of (ADR 0552)', () => {
  it('is the round that succeeded on a commit, whose summary the input shows', () => {
    const batch = afterRefusal(gaugerRound(handOver, done('Ok')));
    assert.ok(handBackInputOf(batch, retry)?.text.includes('Its summary: Ok'));
  });

  it('is none when the round made no commit', () => {
    const batch = afterRefusal(gaugerRound(handOver, succeededAttempt('gauge', 1)));
    assert.equal(handBackInputOf(batch, retry), undefined);
    assert.deepEqual(retryInputOf(batch, retry), oldInput);
  });

  it('is none when the round ended on the commit it started at', () => {
    const batch = afterRefusal(
      gaugerRound(
        handOver,
        succeededWithOutput('gauge', 1, START, { status: 'done', summary: 'Ok' }),
      ),
    );
    assert.equal(handBackInputOf(batch, retry), undefined);
    assert.deepEqual(retryInputOf(batch, retry), oldInput);
  });

  it('is none when the round failed', () => {
    const batch = afterRefusal(gaugerRound(handOver, failedBrewerAttempt('gauge', 1)));
    assert.equal(handBackInputOf(batch, retry), undefined);
    assert.deepEqual(retryInputOf(batch, retry), oldInput);
  });

  it('is none when the round was sent by another step', () => {
    const batch = afterRefusal(gaugerRound({ from: 'taste', why: 'failed' }, done('Ok')));
    assert.equal(handBackInputOf(batch, retry), undefined);
    assert.deepEqual(retryInputOf(batch, retry), oldInput);
  });

  it('is none when the round was sent for findings and not for a failure', () => {
    const batch = afterRefusal(gaugerRound({ from: 'implement', why: 'findings' }, done('Ok')));
    assert.equal(handBackInputOf(batch, retry), undefined);
    assert.deepEqual(retryInputOf(batch, retry), oldInput);
  });

  it('is none when its out doc has no summary', () => {
    const batch = afterRefusal(gaugerRound(handOver, succeededWithOutput('gauge', 1, TIP, null)));
    assert.equal(handBackInputOf(batch, retry), undefined);
    assert.deepEqual(retryInputOf(batch, retry), oldInput);
  });

  it('is none when it started before the refused attempt ended', () => {
    // implement#1 hands over to gauge#1; the hand-back retry implement#2 is refused too and implement#3
    // follows. gauge#1 began before implement#2 ended, so it is not implement#2's.
    const batch = roundBatchOf(
      inOrder([
        scheduledAttempt('implement', 1, tasteRoute),
        startedAttempt('implement', 1, START),
        guardRefusedAttempt('implement', 1),
        ...gaugerRound(handOver, done('Ok')),
        retriedAttempt('implement', 2),
        startedAttempt('implement', 2, START),
        guardRefusedAttempt('implement', 2),
        retriedAttempt('implement', 3),
      ]),
    );
    assert.equal(handBackInputOf(batch, roundRef('implement', 3)), undefined);
  });

  it('is none for a retry after an attempt that failed for another reason', () => {
    const batch = roundBatchOf(
      inOrder([
        scheduledAttempt('implement', 1),
        startedAttempt('implement', 1, START),
        failedBrewerAttempt('implement', 1),
        ...gaugerRound(handOver, done('Ok')),
        retriedAttempt('implement', 2),
      ]),
    );
    assert.equal(handBackInputOf(batch, retry), undefined);
    assert.equal(
      retryInputOf(batch, retry)?.text,
      'The attempt before this one, implement#1, failed: ran out of turns',
    );
  });

  it('is none for a retry of an attempt that failed for another reason, after a Gauger round of an earlier refusal', () => {
    const batch = roundBatchOf(
      inOrder([
        scheduledAttempt('implement', 1, tasteRoute),
        startedAttempt('implement', 1, START),
        guardRefusedAttempt('implement', 1),
        ...gaugerRound(handOver, done('Ok')),
        retriedAttempt('implement', 2),
        startedAttempt('implement', 2, START),
        failedBrewerAttempt('implement', 2),
        retriedAttempt('implement', 3),
      ]),
    );
    assert.equal(handBackInputOf(batch, roundRef('implement', 3)), undefined);
    assert.equal(
      retryInputOf(batch, roundRef('implement', 3))?.text,
      'The attempt before this one, implement#2, failed: ran out of turns',
    );
  });

  it('is none for a first attempt, which retries nothing', () => {
    const batch = roundBatchOf([scheduledAttempt('implement', 1)]);
    assert.equal(handBackInputOf(batch, roundRef('implement', 1)), undefined);
  });

  it('leaves out a summary that looks like a secret', () => {
    const key = ['ghp', 'x'.repeat(36)].join('_');
    const batch = afterRefusal(gaugerRound(handOver, done(`Wrote ${key} to a file`)));
    const text = handBackInputOf(batch, retry)?.text ?? '';
    assert.ok(text.includes('Its summary: [left out: a reason that looks like a secret]'), text);
    assert.ok(!text.includes(key), text);
  });

  it('cuts a summary past the input limit', () => {
    const batch = afterRefusal(gaugerRound(handOver, done('long '.repeat(40_000))));
    const text = handBackInputOf(batch, retry)?.text ?? '';
    assert.match(text, /\[cut: the rest is past the hand-back input's limit of \d+ bytes\]$/);
    assert.ok(Buffer.byteLength(text) < 70_000, String(Buffer.byteLength(text)));
  });
});
