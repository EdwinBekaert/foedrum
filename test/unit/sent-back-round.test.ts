// The round of a step the Cellarman's findings route sent back, read from the events:
// where its worktree started and the red tests the first round named.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sentBackByCellarman, sentBackRound, stepTests } from '../../src/checks/step-commits.ts';
import type { Event } from '../../src/schemas/events.ts';
import { attemptStartedAt, tipOf } from '../helpers/gauge-attempts.ts';
import { firstHead, fixPullRequest } from '../helpers/open-pull-request.ts';
import { attemptOf, batchOf, rewoundTo } from '../helpers/rewind-events.ts';

const base = 'a'.repeat(40);
const roundStart = 'd'.repeat(40);
const retryStart = 'e'.repeat(40);
const cellarman = (stepId: string) => stepId === 'implement';
const findings = { from: 'implement', why: 'findings' } as const;
const named = { tests: ['adds two numbers'], regressionTests: [] };
const failed = { kind: 'failed', retryable: false, reason: 'no commit' } as const;

/** Attempt `attempt` of the Gauger, scheduled as a retry of the attempt before it. */
const retryStartedAt = (attempt: number, commit: string): Event[] =>
  attemptStartedAt('gauge', attempt, commit).map((event) =>
    event.type === 'step.scheduled' ? { ...event, retry: true } : event,
  );

describe('sentBackRound (ADR 0474)', () => {
  it("names where a round the Cellarman's findings route sent back started, and the first round's red tests", () => {
    const batch = batchOf([
      ...attemptStartedAt('gauge', 1, base, { output: named }),
      ...attemptStartedAt('gauge', 2, roundStart, { route: findings }),
    ]);
    assert.deepEqual(sentBackRound(batch, 'gauge', cellarman), {
      from: roundStart,
      redTests: ['adds two numbers'],
      first: { from: base, to: tipOf(1) },
    });
  });

  it('names no red test when the first round named none', () => {
    const batch = batchOf([
      ...attemptStartedAt('gauge', 1, base),
      ...attemptStartedAt('gauge', 2, roundStart, { route: findings }),
    ]);
    assert.deepEqual(sentBackRound(batch, 'gauge', cellarman), {
      from: roundStart,
      redTests: [],
      first: { from: base, to: tipOf(1) },
    });
  });

  it('starts a retry at the worktree of the round it retries, not its own', () => {
    const batch = batchOf([
      ...attemptStartedAt('gauge', 1, base, { output: named }),
      ...attemptStartedAt('gauge', 2, roundStart, { route: findings }).map((event) =>
        event.type === 'step.finished' ? { ...event, outcome: failed } : event,
      ),
      ...retryStartedAt(3, retryStart),
    ]);
    assert.equal(sentBackRound(batch, 'gauge', cellarman)?.from, roundStart);
  });

  it("names the red tests of the current run's first round, not of the run before a rewind", () => {
    const batch = batchOf([
      ...attemptStartedAt('gauge', 1, base, {
        output: { tests: ['old run'], regressionTests: [] },
      }),
      rewoundTo('gauge'),
      ...attemptStartedAt('gauge', 2, base, { output: named }),
      ...attemptStartedAt('gauge', 3, roundStart, { route: findings }),
    ]);
    assert.deepEqual(sentBackRound(batch, 'gauge', cellarman), {
      from: roundStart,
      redTests: ['adds two numbers'],
      first: { from: base, to: tipOf(2) },
    });
  });

  it('is undefined after a rewind when the round sent back is the only success of the current run', () => {
    const batch = batchOf([
      ...attemptStartedAt('gauge', 1, base, { output: named }),
      rewoundTo('gauge'),
      ...attemptStartedAt('gauge', 2, roundStart, { route: findings }),
    ]);
    assert.equal(sentBackRound(batch, 'gauge', cellarman), undefined);
  });

  it('is undefined for a round no route scheduled', () => {
    const batch = batchOf([
      ...attemptStartedAt('gauge', 1, base, { output: named }),
      ...attemptStartedAt('gauge', 2, roundStart),
    ]);
    assert.equal(sentBackRound(batch, 'gauge', cellarman), undefined);
  });

  for (const from of ['mutants', 'taste-tests', 'taste']) {
    it(`names the round a findings route of step ${from}, which is not the Cellarman's, sent back`, () => {
      const batch = batchOf([
        ...attemptStartedAt('gauge', 1, base, { output: named }),
        ...attemptStartedAt('gauge', 2, roundStart, { route: { from, why: 'findings' } }),
      ]);
      assert.deepEqual(sentBackRound(batch, 'gauge', cellarman), {
        from: roundStart,
        redTests: ['adds two numbers'],
        first: { from: base, to: tipOf(1) },
      });
    });
  }

  for (const from of ['red', 'mutants']) {
    it(`is undefined for a round the failed route of step ${from}, which is not the Cellarman's, sent back: regression test`, () => {
      const batch = batchOf([
        ...attemptStartedAt('gauge', 1, base, { output: named }),
        ...attemptStartedAt('gauge', 2, roundStart, { route: { from, why: 'failed' } }),
      ]);
      assert.equal(sentBackRound(batch, 'gauge', cellarman), undefined);
    });
  }

  it("names the round the Cellarman's failed route, the guard's hand-over, sent back (ADR 0528)", () => {
    const batch = batchOf([
      ...attemptStartedAt('gauge', 1, base, { output: named }),
      ...attemptStartedAt('gauge', 2, roundStart, { route: { from: 'implement', why: 'failed' } }),
    ]);
    assert.deepEqual(sentBackRound(batch, 'gauge', cellarman), {
      from: roundStart,
      redTests: ['adds two numbers'],
      first: { from: base, to: tipOf(1) },
    });
  });

  it('is undefined for a step the batch has no attempt of', () => {
    const batch = batchOf(attemptStartedAt('gauge', 1, base, { output: named }));
    assert.equal(sentBackRound(batch, 'red', cellarman), undefined);
  });

  it('is undefined for a step none of whose attempts succeeded', () => {
    const batch = batchOf(attemptOf('gauge', 1, { route: findings }, failed));
    assert.equal(sentBackRound(batch, 'gauge', cellarman), undefined);
  });

  it('is undefined for a round whose worktree is not known', () => {
    const batch = batchOf([
      ...attemptStartedAt('gauge', 1, base, { output: named }),
      ...attemptOf('gauge', 2, { route: findings }),
    ]);
    assert.equal(sentBackRound(batch, 'gauge', cellarman), undefined);
  });

  it('is undefined when the first round recorded no tip', () => {
    const batch = batchOf([
      ...attemptStartedAt('gauge', 1, base, { output: named }).map((event) =>
        event.type === 'step.finished' ? { ...event, tip: undefined } : event,
      ),
      ...attemptStartedAt('gauge', 2, roundStart, { route: findings }),
    ]);
    assert.equal(sentBackRound(batch, 'gauge', cellarman), undefined);
  });

  it('is undefined for a round whose first attempt never started', () => {
    const batch = batchOf([
      ...attemptStartedAt('gauge', 1, base, { output: named }),
      ...attemptOf('gauge', 2, { route: findings }).slice(0, 1),
      ...retryStartedAt(3, retryStart),
    ]);
    assert.equal(sentBackRound(batch, 'gauge', cellarman), undefined);
  });
});

describe('sentBackRound for the round a rewind with a note scheduled (ADR 1639)', () => {
  const note = 'Rewrite these tests on eventBuilders';

  it("names the round a rewind with a note scheduled, and the red tests of the run before the rewind, though it is its run's only success", () => {
    const batch = batchOf([
      ...attemptStartedAt('gauge', 1, base, { output: named }),
      rewoundTo('gauge', note),
      ...attemptStartedAt('gauge', 2, roundStart),
    ]);
    const round = sentBackRound(batch, 'gauge', cellarman);
    assert.equal(round?.from, roundStart);
    assert.deepEqual(round?.redTests, ['adds two numbers']);
  });

  it('starts a retry of that round at the worktree of the round it retries', () => {
    const batch = batchOf([
      ...attemptStartedAt('gauge', 1, base, { output: named }),
      rewoundTo('gauge', note),
      ...attemptStartedAt('gauge', 2, roundStart).map((event) =>
        event.type === 'step.finished' ? { ...event, outcome: failed } : event,
      ),
      ...retryStartedAt(3, retryStart),
    ]);
    const round = sentBackRound(batch, 'gauge', cellarman);
    assert.equal(round?.from, roundStart);
    assert.deepEqual(round?.redTests, ['adds two numbers']);
  });

  it('is undefined for a round a rewind with no note scheduled: regression test', () => {
    const batch = batchOf([
      ...attemptStartedAt('gauge', 1, base, { output: named }),
      rewoundTo('gauge'),
      ...attemptStartedAt('gauge', 2, roundStart),
    ]);
    assert.equal(sentBackRound(batch, 'gauge', cellarman), undefined);
  });

  it('is undefined for a round a rewind with a note scheduled when no round succeeded before it: regression test', () => {
    const batch = batchOf([
      ...attemptOf('gauge', 1, {}, failed),
      rewoundTo('gauge', note),
      ...attemptStartedAt('gauge', 2, roundStart),
    ]);
    assert.equal(sentBackRound(batch, 'gauge', cellarman), undefined);
  });

  it('is undefined for a round a rewind with a note scheduled whose worktree is not known: regression test', () => {
    const batch = batchOf([
      ...attemptStartedAt('gauge', 1, base, { output: named }),
      rewoundTo('gauge', note),
      ...attemptOf('gauge', 2),
    ]);
    assert.equal(sentBackRound(batch, 'gauge', cellarman), undefined);
  });

  it('is undefined for a later round of the step that no route sent, after the rewind round succeeded: regression test', () => {
    const batch = batchOf([
      ...attemptStartedAt('gauge', 1, base, { output: named }),
      rewoundTo('gauge', note),
      ...attemptStartedAt('gauge', 2, roundStart),
      ...attemptStartedAt('gauge', 3, retryStart),
    ]);
    assert.equal(sentBackRound(batch, 'gauge', cellarman), undefined);
  });

  it('is undefined for a round of another step than the one the rewind went to: regression test', () => {
    const batch = batchOf([
      ...attemptStartedAt('gauge', 1, base, { output: named }),
      ...attemptOf('implement', 1),
      rewoundTo('implement', note),
      ...attemptStartedAt('gauge', 2, roundStart),
    ]);
    assert.equal(sentBackRound(batch, 'gauge', cellarman), undefined);
  });
});

// A rewind to a step past the Gauger leaves the round a route sent back as the only success of the
// new run. It is still a round sent back, and the run before's latest success is its first round.
describe('sentBackRound for a round a route sent back after a rewind to green (#1937)', () => {
  /** The first round, green, a rewind to green and the attempt it scheduled. */
  const rewoundToGreen = (): Event[] => [
    ...attemptStartedAt('gauge', 1, base, { output: named }),
    ...attemptOf('green', 1),
    rewoundTo('green'),
    ...attemptOf('green', 2),
  ];

  for (const [from, why] of [
    ['mutants', 'findings'],
    ['implement', 'findings'],
    ['taste-tests', 'findings'],
    ['implement', 'failed'],
  ] as const) {
    it(`names the round the ${why} route of step ${from} sent back, with the latest success of the run before as its first round`, () => {
      const batch = batchOf([
        ...rewoundToGreen(),
        ...attemptStartedAt('gauge', 2, roundStart, { route: { from, why } }),
      ]);
      assert.deepEqual(sentBackRound(batch, 'gauge', cellarman), {
        from: roundStart,
        redTests: ['adds two numbers'],
        first: { from: base, to: tipOf(1) },
      });
    });
  }

  it('takes the latest success of the run before as the first round, not its first', () => {
    const batch = batchOf([
      ...attemptStartedAt('gauge', 1, base, { output: named }),
      ...attemptStartedAt('gauge', 2, roundStart, {
        route: findings,
        output: { tests: ['adds again'], regressionTests: [] },
      }),
      ...attemptOf('green', 1),
      rewoundTo('green'),
      ...attemptOf('green', 2),
      ...attemptStartedAt('gauge', 3, retryStart, { route: { from: 'mutants', why: 'findings' } }),
    ]);
    assert.deepEqual(sentBackRound(batch, 'gauge', cellarman), {
      from: retryStart,
      redTests: ['adds again'],
      first: { from: roundStart, to: tipOf(2) },
    });
  });

  it('starts a retry of the round a route sent back after a rewind to green at the worktree of the round it retries', () => {
    const batch = batchOf([
      ...rewoundToGreen(),
      ...attemptStartedAt('gauge', 2, roundStart, {
        route: { from: 'mutants', why: 'findings' },
      }).map((event) => (event.type === 'step.finished' ? { ...event, outcome: failed } : event)),
      ...retryStartedAt(3, retryStart),
    ]);
    const round = sentBackRound(batch, 'gauge', cellarman);
    assert.equal(round?.from, roundStart);
    assert.deepEqual(round?.first, { from: base, to: tipOf(1) });
  });

  it('is undefined for a round no route scheduled after a rewind to green: regression test', () => {
    const batch = batchOf([...rewoundToGreen(), ...attemptStartedAt('gauge', 2, roundStart)]);
    assert.equal(sentBackRound(batch, 'gauge', cellarman), undefined);
  });

  it("is undefined for a round the failed route of a step that is not the Cellarman's scheduled after a rewind to green: regression test", () => {
    const batch = batchOf([
      ...rewoundToGreen(),
      ...attemptStartedAt('gauge', 2, roundStart, { route: { from: 'mutants', why: 'failed' } }),
    ]);
    assert.equal(sentBackRound(batch, 'gauge', cellarman), undefined);
  });

  it('is undefined when no round succeeded before the rewind to green: regression test', () => {
    const batch = batchOf([
      ...attemptOf('gauge', 1, {}, failed),
      ...attemptOf('green', 1),
      rewoundTo('green'),
      ...attemptOf('green', 2),
      ...attemptStartedAt('gauge', 2, roundStart, { route: findings }),
    ]);
    assert.equal(sentBackRound(batch, 'gauge', cellarman), undefined);
  });

  it('is undefined when the latest success before the rewind to green recorded no tip: regression test', () => {
    const batch = batchOf([
      ...attemptStartedAt('gauge', 1, base, { output: named }).map((event) =>
        event.type === 'step.finished' ? { ...event, tip: undefined } : event,
      ),
      ...attemptOf('green', 1),
      rewoundTo('green'),
      ...attemptOf('green', 2),
      ...attemptStartedAt('gauge', 2, roundStart, { route: findings }),
    ]);
    assert.equal(sentBackRound(batch, 'gauge', cellarman), undefined);
  });
});

describe('stepTests for a step with no succeeded attempt (ADR 0474)', () => {
  it('names no tests, whether the step failed or has no attempt', () => {
    const batch = batchOf([
      ...attemptStartedAt('gauge', 1, base, { output: named }),
      ...attemptOf('red', 1, {}, failed),
    ]);
    assert.deepEqual(stepTests(batch, 'gauge'), {
      tests: ['adds two numbers'],
      regressionTests: [],
    });
    assert.equal(stepTests(batch, 'red'), undefined);
    assert.equal(stepTests(batch, 'implement'), undefined);
  });
});

describe('sentBackByCellarman for a step the batch has none of (ADR 0474)', () => {
  it('is true for a step the batch has and false for one it has none of', () => {
    const batch = batchOf(attemptStartedAt('gauge', 1, base, { route: findings }));
    assert.equal(sentBackByCellarman(batch, 'gauge', 1, cellarman), true);
    assert.equal(sentBackByCellarman(batch, 'red', 1, cellarman), false);
  });

  it("is false for a round the red proof's failed route sent back: regression test", () => {
    const batch = batchOf(
      attemptStartedAt('gauge', 1, base, { route: { from: 'red', why: 'failed' } }),
    );
    assert.equal(sentBackByCellarman(batch, 'gauge', 1, cellarman), false);
  });

  it("is true for a round the Cellarman's failed route, the guard's hand-over, sent back (ADR 0528)", () => {
    const batch = batchOf(
      attemptStartedAt('gauge', 1, base, { route: { from: 'implement', why: 'failed' } }),
    );
    assert.equal(sentBackByCellarman(batch, 'gauge', 1, cellarman), true);
  });

  it("is false for a round the Cellarman's pull request route sent back: regression test", () => {
    const route = {
      from: 'implement',
      why: 'pull_request',
      pullRequest: fixPullRequest,
      head: firstHead,
    } as const;
    const batch = batchOf(attemptStartedAt('gauge', 1, base, { route }));
    assert.equal(sentBackByCellarman(batch, 'gauge', 1, cellarman), false);
  });
});
