// Which folder of a lost session a new one is told about.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Attempt, Step } from '../../src/engine/fold.ts';
import { lostReason } from '../../src/engine/lost-reason.ts';
import { lostSessionFolder } from '../../src/engine/session-resume.ts';

const at = '2026-10-22T12:00:00.000Z';
const lost = lostReason(`the lease of ann expired at ${at}`);

/** A finished attempt that failed for `reason`, after a session in `folder` when it names one. */
const failed = (attempt: number, reason: string, folder?: string): Attempt => ({
  phase: 'finished',
  attempt,
  deadlineAt: at,
  startedAt: at,
  finishedAt: at,
  outcome: { kind: 'failed', retryable: true, reason },
  ...(folder === undefined
    ? {}
    : { session: { id: `s${attempt}`, agent: 'claude', worktree: folder } }),
});

const stepOf = (...attempts: Attempt[]): Step => ({
  id: 'panel',
  attempts: new Map(attempts.map((each) => [each.attempt, each])),
  inputs: [],
});

describe('lostSessionFolder', () => {
  it('is the folder of the lost session, past a later attempt that opened none', () => {
    const step = stepOf(failed(1, lost, '/one'), failed(2, 'it waits for a session'), {
      phase: 'scheduled',
      attempt: 3,
      deadlineAt: at,
    });
    assert.equal(lostSessionFolder(step, 3), '/one');
  });

  it('is none once a later session ended another way', () => {
    const step = stepOf(failed(1, lost, '/one'), failed(2, 'the out doc is missing', '/two'));
    assert.equal(lostSessionFolder(step, 3), undefined);
  });

  it('is of an attempt before the one asked about', () => {
    const step = stepOf(failed(1, lost, '/one'), failed(2, lost, '/two'));
    assert.equal(lostSessionFolder(step, 2), '/one');
  });

  it('is none for a first attempt', () => {
    assert.equal(lostSessionFolder(stepOf(failed(1, lost, '/one')), 1), undefined);
  });
});
