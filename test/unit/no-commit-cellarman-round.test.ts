// A Cellarman's `done` with no commit, settled with the limits the plan gives his round (ADR 1415,
// which amends ADR 0514): it goes on after a Gauger round that committed, since the Gauger's new or changed
// test passes on the code already, once a round of his before the Gauger's succeeded (ADR 1469), and after a failing check he judged not in the code, once; a
// round where nobody committed and nothing failed outside the code stays the divergence stop. The
// limits are the real ones of `createAttemptPlans` on the default deep-brew recipe, the end the
// runner's `settleAttempt`.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type AttemptFacts, settleAttempt } from '../../src/engine/brewer-runner.ts';
import type { Event, ScheduleRoute } from '../../src/schemas/events.ts';
import {
  answeredFindings,
  failedBrewerAttempt,
  failedCheckAttempt,
  foundFindingsAttempt,
  refusedByGuardAttempt,
  retriedAttempt,
  scheduledAttempt,
  startedAttempt,
  stuckOnFindings,
  succeededAttempt,
  succeededWithOutput,
} from '../helpers/commit-round-events.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';
import { stepLimits } from '../helpers/step-limits.ts';

const BASE = 'a'.repeat(40);
const TESTS = 'b'.repeat(40);
const FIRST = 'c'.repeat(40);
const GAUGER = 'e'.repeat(40);

const head: Event[] = [
  {
    type: 'batch.ordered',
    batchId: 'b1',
    order: { issue: 100 },
    routeBy: '2026-12-31T00:00:00.000Z',
  },
  {
    type: 'batch.recipe_chosen',
    batchId: 'b1',
    recipe: 'deep-brew',
    reason: 'a shared path',
    source: 'label',
  },
];

/** The Gauger's first round, which committed TESTS, its red proof and the Taster of its tests. */
const tested: Event[] = [
  scheduledAttempt('gauge', 1),
  startedAttempt('gauge', 1, BASE),
  succeededAttempt('gauge', 1, TESTS),
  scheduledAttempt('red', 1),
  startedAttempt('red', 1, TESTS),
  succeededAttempt('red', 1, undefined, true),
  scheduledAttempt('taste-tests', 1),
  startedAttempt('taste-tests', 1, TESTS),
  succeededAttempt('taste-tests', 1),
];

/** The Cellarman's first round, which committed FIRST, the Finer and green that passed on it. */
const implemented: Event[] = [
  scheduledAttempt('implement', 1),
  startedAttempt('implement', 1, TESTS),
  succeededAttempt('implement', 1, FIRST),
  scheduledAttempt('fine', 1),
  startedAttempt('fine', 1, FIRST),
  succeededAttempt('fine', 1, FIRST),
  scheduledAttempt('green', 1),
  startedAttempt('green', 1, FIRST),
  succeededAttempt('green', 1, undefined, true),
];

/** What stopped the batch and sent it to the Gauger first, with the commit the Gauger started at. */
const SOURCES = {
  // Brett's surviving mutant (ADR 0319).
  mutants: {
    at: FIRST,
    why: 'findings',
    events: [
      ...implemented,
      scheduledAttempt('mutants', 1),
      startedAttempt('mutants', 1, FIRST),
      foundFindingsAttempt('mutants', 1),
    ],
  },
  // The Taster's finding about a test the Gauger committed (ADR 0506).
  taste: {
    at: FIRST,
    why: 'findings',
    events: [
      ...implemented,
      scheduledAttempt('mutants', 1),
      startedAttempt('mutants', 1, FIRST),
      succeededAttempt('mutants', 1),
      scheduledAttempt('taste', 1),
      startedAttempt('taste', 1, FIRST),
      foundFindingsAttempt('taste', 1),
    ],
  },
  // The Cellarman's own round, refused by the tests-unchanged guard, which hands it over along a
  // `failed` route (ADR 0358).
  implement: {
    at: TESTS,
    why: 'failed',
    events: [
      scheduledAttempt('implement', 1),
      startedAttempt('implement', 1, TESTS),
      refusedByGuardAttempt('implement', 1),
    ],
  },
} as const;

type Source = keyof typeof SOURCES;

/**
 * The batch at the Cellarman's second round, which started at the Gauger's tip: the Gauger's round
 * that `source` sent, its red proof and the Taster of its tests. `tip` is GAUGER when the Gauger
 * committed, its start when not.
 */
const afterGauger = (source: Source, tip: string, route?: ScheduleRoute): Event[] => {
  const { at, why, events } = SOURCES[source];
  return [
    ...head,
    ...tested,
    ...events,
    scheduledAttempt('gauge', 2, { from: source, why }),
    startedAttempt('gauge', 2, at),
    succeededAttempt('gauge', 2, tip),
    scheduledAttempt('red', 2),
    startedAttempt('red', 2, tip),
    succeededAttempt('red', 2, undefined, true),
    scheduledAttempt('taste-tests', 2),
    startedAttempt('taste-tests', 2, tip),
    succeededAttempt('taste-tests', 2),
    scheduledAttempt('implement', 2, route),
    startedAttempt('implement', 2, tip),
  ];
};

const SUMMARY = 'Nothing to change';

/** The Cellarman's `done` of attempt `attempt`, with `dispositions` when given and `commits` made. */
const settle = (
  events: readonly Event[],
  attempt: number,
  dispositions?: readonly Record<string, unknown>[],
  commits = 0,
) => {
  const seen: AttemptFacts = {
    exit: { kind: 'exited', code: 0 },
    outDoc: outDoc({
      status: 'done',
      summary: SUMMARY,
      ...(dispositions === undefined ? {} : { dispositions }),
    }),
    commits: { kind: 'counted', count: commits },
    denials: 0,
    deniedTools: [],
    turns: 3,
  };
  return settleAttempt(seen, stepLimits(events, 'implement', attempt));
};

/** The divergence stop of a `done` with no commit, naming the commit the round started at. */
const diverged = (start: string) => ({
  kind: 'blocked',
  blockerKind: 'divergence',
  summary: `the out doc says done, but the brewer made no commit since ${start.slice(0, 7)}: ${SUMMARY}`,
});

describe('a Cellarman round with no commit after a Gauger round that committed (#1415)', () => {
  for (const source of ['mutants', 'taste'] as const) {
    it(`goes on when the Gauger's round sent by ${source} committed the test the code already passes`, () => {
      const ending = settle(afterGauger(source, GAUGER), 2);
      assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
    });
  }

  it('stops as the divergence when his first round was refused by the tests guard, then the Gauger’s round committed: none of his code is on the tree', () => {
    assert.deepEqual(settle(afterGauger('implement', GAUGER), 2), diverged(GAUGER));
  });

  /**
   * His first round succeeded and green passed on it; his second round was refused by the tests
   * guard, which handed it to the Gauger; the Gauger's round committed GAUGER, and his third round
   * started on it.
   */
  const refusedAfterSucceeding: Event[] = [
    ...head,
    ...tested,
    ...implemented,
    scheduledAttempt('implement', 2),
    startedAttempt('implement', 2, FIRST),
    refusedByGuardAttempt('implement', 2),
    scheduledAttempt('gauge', 2, { from: 'implement', why: 'failed' }),
    startedAttempt('gauge', 2, FIRST),
    succeededAttempt('gauge', 2, GAUGER),
    scheduledAttempt('red', 2),
    startedAttempt('red', 2, GAUGER),
    succeededAttempt('red', 2, undefined, true),
    scheduledAttempt('taste-tests', 2),
    startedAttempt('taste-tests', 2, GAUGER),
    succeededAttempt('taste-tests', 2),
    scheduledAttempt('implement', 3),
    startedAttempt('implement', 3, GAUGER),
  ];

  it('regression test: goes on when his second round was refused by the tests guard but his first round succeeded', () => {
    const ending = settle(refusedAfterSucceeding, 3);
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });

  /**
   * The Taster's two findings, one about a test the Gauger committed and one about the code; the
   * person's answer that fixes both, the Gauger's round that committed GAUGER, and the code round
   * handed on from it along the Taster's findings route, which holds only the code finding (ADR 0506).
   */
  const testFinding = {
    file: 'test/add.test.ts',
    line: 4,
    severity: 'major',
    why: 'the test never checks a negative sum',
    introduced: true,
  } as const;
  const codeFinding = {
    file: 'src/add.ts',
    line: 7,
    severity: 'major',
    why: 'add ignores a negative number',
    introduced: true,
  } as const;
  const handedOn: Event[] = [
    ...head,
    ...tested,
    ...implemented,
    scheduledAttempt('mutants', 1),
    startedAttempt('mutants', 1, FIRST),
    succeededAttempt('mutants', 1),
    scheduledAttempt('taste', 1),
    startedAttempt('taste', 1, FIRST),
    foundFindingsAttempt('taste', 1, [testFinding, codeFinding]),
    stuckOnFindings('taste', [testFinding, codeFinding]),
    answeredFindings([1, 2], [], [1]),
    scheduledAttempt('gauge', 2, { from: 'taste', why: 'findings' }),
    startedAttempt('gauge', 2, FIRST),
    succeededAttempt('gauge', 2, GAUGER),
    scheduledAttempt('implement', 2, { from: 'taste', why: 'findings' }),
    startedAttempt('implement', 2, GAUGER),
  ];

  it('regression test: stays the divergence stop in a code round handed on from the Gauger, when he answers none of the code findings it carries', () => {
    assert.deepEqual(settle(handedOn, 2), diverged(GAUGER));
  });

  it('regression test: goes on in a code round handed on from the Gauger, when he dismisses the code finding it carries at its place', () => {
    const dismissed = [
      {
        disposition: 'dismissed',
        file: 'src/add.ts',
        line: 7,
        why: 'a negative sum is refused earlier',
      },
    ];
    const ending = settle(handedOn, 2, dismissed);
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });

  it('regression test: stays the divergence stop when the Gauger’s round committed nothing and he committed nothing', () => {
    assert.deepEqual(settle(afterGauger('mutants', FIRST), 2), diverged(FIRST));
  });

  it('regression test: stays the divergence stop in the first round, after the Gauger’s first tests, which the red proof showed failing', () => {
    const events = [
      ...head,
      ...tested,
      scheduledAttempt('implement', 1),
      startedAttempt('implement', 1, TESTS),
    ];
    assert.deepEqual(settle(events, 1), diverged(TESTS));
  });

  /** The Gauger's tests found wanting by their Taster, his round that committed GAUGER, and the checks after it, before any Cellarman round. */
  const gaugerFixedTests: Event[] = [
    ...head,
    scheduledAttempt('gauge', 1),
    startedAttempt('gauge', 1, BASE),
    succeededAttempt('gauge', 1, TESTS),
    scheduledAttempt('red', 1),
    startedAttempt('red', 1, TESTS),
    succeededAttempt('red', 1, undefined, true),
    scheduledAttempt('taste-tests', 1),
    startedAttempt('taste-tests', 1, TESTS),
    foundFindingsAttempt('taste-tests', 1),
    scheduledAttempt('gauge', 2, { from: 'taste-tests', why: 'findings' }),
    startedAttempt('gauge', 2, TESTS),
    succeededAttempt('gauge', 2, GAUGER),
    scheduledAttempt('red', 2),
    startedAttempt('red', 2, GAUGER),
    succeededAttempt('red', 2, undefined, true),
    scheduledAttempt('taste-tests', 2),
    startedAttempt('taste-tests', 2, GAUGER),
    succeededAttempt('taste-tests', 2),
  ];

  it('goes on only from his second round: his first round after a Gauger round sent back by the Taster’s findings stops, his second after one sent by a mutant goes on', () => {
    const firstRound: Event[] = [
      ...gaugerFixedTests,
      scheduledAttempt('implement', 1),
      startedAttempt('implement', 1, GAUGER),
    ];
    assert.deepEqual(settle(firstRound, 1), diverged(GAUGER));
    const secondRound = settle(afterGauger('mutants', GAUGER), 2);
    assert.equal(secondRound.kind, 'succeeded', JSON.stringify(secondRound));
  });

  it('regression test: stays the divergence stop in a retry of his first round, which is attempt 2 but not his second round', () => {
    const retried: Event[] = [
      ...gaugerFixedTests,
      scheduledAttempt('implement', 1),
      startedAttempt('implement', 1, GAUGER),
      failedBrewerAttempt('implement', 1),
      retriedAttempt('implement', 2),
      startedAttempt('implement', 2, GAUGER),
    ];
    assert.deepEqual(settle(retried, 2), diverged(GAUGER));
  });

  it('regression test: succeeds with a commit, as it does for any done with one', () => {
    const ending = settle(afterGauger('mutants', GAUGER), 2, undefined, 1);
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });
});

describe('a Cellarman round with no commit after a failing check (#1415)', () => {
  const GREEN: ScheduleRoute = { from: 'green', why: 'failed' };
  const slow = {
    disposition: 'not-this-changes',
    why: 'test/unit/mash.test.ts timed out while loading, and passed on its second run',
  };

  /** The Cellarman's first round, the Finer, and green that failed; then his second round, which started at FIRST. */
  const failedOnce = (): Event[] => [
    ...head,
    ...tested,
    scheduledAttempt('implement', 1),
    startedAttempt('implement', 1, TESTS),
    succeededAttempt('implement', 1, FIRST),
    scheduledAttempt('fine', 1),
    startedAttempt('fine', 1, FIRST),
    succeededAttempt('fine', 1, FIRST),
    scheduledAttempt('green', 1),
    startedAttempt('green', 1, FIRST),
    failedCheckAttempt('green', 1),
    scheduledAttempt('implement', 2, GREEN),
    startedAttempt('implement', 2, FIRST),
  ];

  /** The same, after his second round judged the failure not in the code and green failed again. */
  const failedTwice = (): Event[] => [
    ...failedOnce(),
    succeededWithOutput('implement', 2, FIRST, {
      status: 'done',
      summary: SUMMARY,
      dispositions: [slow],
    }),
    scheduledAttempt('green', 2),
    startedAttempt('green', 2, FIRST),
    failedCheckAttempt('green', 2),
    scheduledAttempt('implement', 3, GREEN),
    startedAttempt('implement', 3, FIRST),
  ];

  it('goes on when he judged the failure not in the code and committed nothing', () => {
    const ending = settle(failedOnce(), 2, [slow]);
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });

  it('regression test: stays the divergence stop when he says nothing of the failure and committed nothing', () => {
    assert.deepEqual(settle(failedOnce(), 2), diverged(FIRST));
  });

  it('regression test: stays the divergence stop when he marks the failure fixed and committed nothing', () => {
    assert.deepEqual(settle(failedOnce(), 2, [{ disposition: 'fixed' }]), diverged(FIRST));
  });

  it('regression test: stays the divergence stop when the same check failed again after the one it was judged for', () => {
    assert.deepEqual(settle(failedTwice(), 3, [slow]), diverged(FIRST));
  });

  it('regression test: succeeds with a commit in the round after the second failure', () => {
    const ending = settle(failedTwice(), 3, [{ disposition: 'fixed' }], 1);
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });
});
