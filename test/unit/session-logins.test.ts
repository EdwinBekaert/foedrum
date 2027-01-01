// Which logins a session may be under after runs that did not all reach claude, and so when a
// resume of it needs leave to switch the account. Events only; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lostReason } from '../../src/engine/lost-reason.ts';
import { switchesLogin } from '../../src/engine/session-resume.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import { eventBuilders } from '../helpers/events.ts';
import { unreachableOutcome } from '../helpers/failed-attempt.ts';
import {
  batchOf,
  claude,
  crashed,
  id,
  plan,
  scheduled,
  worktree,
} from '../helpers/session-events.ts';

/** A run of session `id(1)` on `agent`: the first begins it, each later one resumes it. */
const run = (
  n: number,
  agent: string,
  outcome: StepOutcome = crashed,
  reported = true,
): Event[] => [
  scheduled(n, n > 1),
  eventBuilders['step.started']({
    ...plan(n),
    session: {
      id: id(1),
      agent,
      worktree: worktree(1).path,
      ...(n === 1 ? {} : { resumes: id(1) }),
    },
    worktree: worktree(1),
  }),
  eventBuilders['step.finished']({
    ...plan(n),
    outcome,
    ...(reported ? { program: claude } : {}),
  }),
];

const cutOff: StepOutcome = {
  ...crashed,
  reason: lostReason('the lease of cellar expired at 2026-10-22T12:00:00.000Z'),
};

/** Whether the last of `runs`, attempt `n`, may resume under another login than its agent's. */
const switches = (n: number, runs: Event[][], chain = ['sub', 'api']): boolean => {
  const step = batchOf(runs.flat()).steps.get('plan');
  const attempt = step?.attempts.get(n);
  assert.ok(step && attempt && attempt.phase !== 'scheduled');
  return switchesLogin(step, attempt, chain);
};

describe('the logins a resumed session may be under', () => {
  it('leaves out a run on the backup that never reached claude', () => {
    const unrun = run(2, 'api', unreachableOutcome(), false);

    assert.equal(switches(3, [run(1, 'sub'), unrun, run(3, 'api')]), true);
  });

  it('keeps the earlier login beside that of a run that was cut off', () => {
    const lost = run(2, 'api', cutOff, false);

    assert.equal(switches(3, [run(1, 'sub'), lost, run(3, 'api')]), true);
    assert.equal(switches(3, [run(1, 'sub'), lost, run(3, 'sub')]), true);
  });

  it('ends at the latest run claude reported', () => {
    assert.equal(switches(3, [run(1, 'sub'), run(2, 'api'), run(3, 'api')]), false);
  });

  it('allows no switch when one of those logins is of no agent of the chain', () => {
    const runs = [run(1, 'old'), run(2, 'api', cutOff, false), run(3, 'sub')];

    assert.equal(switches(3, runs), false);
    assert.equal(switches(3, runs, ['sub', 'api', 'old']), true);
  });

  it('is no switch for the run that began the session', () => {
    assert.equal(switches(1, [run(1, 'sub')]), false);
  });
});
