// A Cellarman's `done` with no commit, settled with the limits the plan gives his round: it goes on
// in a round nothing sent back, after a Gauger round that committed or not, and in his first round.
// A round a failed check, a failed merged-tree check or findings sent back goes on only when he
// answers every finding, and stops as a divergence otherwise.
// The limits are the real ones of `createAttemptPlans` on the default deep-brew recipe,
// the end the runner's `settleAttempt`.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type AttemptFacts, settleAttempt } from '../../src/engine/brewer-runner.ts';
import type { Event, ScheduleRoute } from '../../src/schemas/events.ts';
import { mergedCheckRoute } from '../helpers/answered-round.ts';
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
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';
import { baseChecked, baseTip, mergedFailure } from '../helpers/open-pull-request.ts';
import { stepLimits } from '../helpers/step-limits.ts';

const BASE = 'a'.repeat(40);
const TESTS = 'b'.repeat(40);
const FIRST = 'c'.repeat(40);
const GAUGER = 'e'.repeat(40);

const head: Event[] = [
  eventBuilders['batch.ordered']({
    batchId: 'b1',
    order: { issue: 100 },
    routeBy: '2026-12-31T00:00:00.000Z',
  }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'deep-brew', reason: 'a shared path' }),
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
  // Brett's surviving mutant.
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
  // The Taster's finding about a test the Gauger committed.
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
  // `failed` route.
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

/** The stop of a `done` with no commit since `since`: a divergence a human sees. */
const stoppedSince = (since: string) => ({
  kind: 'blocked',
  blockerKind: 'divergence',
  summary: `the out doc says done, but the brewer made no commit since ${since.slice(0, 7)}: ${SUMMARY}`,
});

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

describe('a Cellarman round with no commit after a Gauger round that committed (#1415)', () => {
  for (const source of ['mutants', 'taste'] as const) {
    it(`goes on when the Gauger's round sent by ${source} committed the test the code already passes`, () => {
      const ending = settle(afterGauger(source, GAUGER), 2);
      assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
    });
  }

  it('goes on when his first round was refused by the tests guard, then the Gauger’s round committed: his quick checks run on the tip', () => {
    const ending = settle(afterGauger('implement', GAUGER), 2);
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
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
   * handed on from it along the Taster's findings route, which holds only the code finding.
   */
  const testFinding = {
    file: 'test/add.test.ts',
    line: 4,
    severity: 'major',
    why: 'the test never checks a negative sum',
    introduced: true,
    confidence: 0.9,
  } as const;
  const codeFinding = {
    file: 'src/add.ts',
    line: 7,
    severity: 'major',
    why: 'add ignores a negative number',
    introduced: true,
    confidence: 0.9,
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

  it('stops in a code round handed on from the Gauger when he answers none of the code findings it carries', () => {
    const ending = settle(handedOn, 2);
    assert.deepEqual(ending, stoppedSince(GAUGER));
  });

  it('regression test: goes on in a code round handed on from the Gauger, when he dismisses each of the two code findings it carries', () => {
    const second = { ...codeFinding, file: 'src/sub.ts', line: 3, why: 'sub ignores a zero' };
    const events: Event[] = [
      ...head,
      ...tested,
      ...implemented,
      scheduledAttempt('mutants', 1),
      startedAttempt('mutants', 1, FIRST),
      succeededAttempt('mutants', 1),
      scheduledAttempt('taste', 1),
      startedAttempt('taste', 1, FIRST),
      foundFindingsAttempt('taste', 1, [testFinding, codeFinding, second]),
      stuckOnFindings('taste', [testFinding, codeFinding, second]),
      answeredFindings([1, 2, 3], [], [1]),
      scheduledAttempt('gauge', 2, { from: 'taste', why: 'findings' }),
      startedAttempt('gauge', 2, FIRST),
      succeededAttempt('gauge', 2, GAUGER),
      scheduledAttempt('implement', 2, { from: 'taste', why: 'findings' }),
      startedAttempt('implement', 2, GAUGER),
    ];
    const dismissed = [
      { disposition: 'dismissed', file: 'src/add.ts', line: 7, why: 'refused earlier' },
      { disposition: 'dismissed', file: 'src/sub.ts', line: 3, why: 'a zero is refused earlier' },
    ];
    const ending = settle(events, 2, dismissed);
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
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

  it('goes on when the Gauger’s round committed nothing and he committed nothing', () => {
    const ending = settle(afterGauger('mutants', FIRST), 2);
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });

  it('goes on in the first round, after the Gauger’s first tests, when he commits nothing', () => {
    const events = [
      ...head,
      ...tested,
      scheduledAttempt('implement', 1),
      startedAttempt('implement', 1, TESTS),
    ];
    const ending = settle(events, 1);
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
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

  it('goes on in his first round after a Gauger round sent back by the Taster’s findings, as in his second after one sent by a mutant', () => {
    const firstRound: Event[] = [
      ...gaugerFixedTests,
      scheduledAttempt('implement', 1),
      startedAttempt('implement', 1, GAUGER),
    ];
    const first = settle(firstRound, 1);
    assert.equal(first.kind, 'succeeded', JSON.stringify(first));
    const secondRound = settle(afterGauger('mutants', GAUGER), 2);
    assert.equal(secondRound.kind, 'succeeded', JSON.stringify(secondRound));
  });

  it('goes on in a retry of his first round, which is attempt 2 but not his second round', () => {
    const retried: Event[] = [
      ...gaugerFixedTests,
      scheduledAttempt('implement', 1),
      startedAttempt('implement', 1, GAUGER),
      failedBrewerAttempt('implement', 1),
      retriedAttempt('implement', 2),
      startedAttempt('implement', 2, GAUGER),
    ];
    const ending = settle(retried, 2);
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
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

  it('stops when he says nothing of the failure and committed nothing, though his quick checks hold the tip', () => {
    const ending = settle(failedOnce(), 2);
    assert.deepEqual(ending, stoppedSince(FIRST));
  });

  it('a round that answers a finding fixed with no commit still stops for a person', () => {
    const ending = settle(failedOnce(), 2, [{ disposition: 'fixed' }]);
    assert.deepEqual(ending, stoppedSince(FIRST));
  });

  it('stops when the same check failed again after the one it was judged for', () => {
    const ending = settle(failedTwice(), 3, [slow]);
    assert.deepEqual(ending, stoppedSince(FIRST));
  });

  it('regression test: succeeds with a commit in the round after the second failure', () => {
    const ending = settle(failedTwice(), 3, [{ disposition: 'fixed' }], 1);
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });
});

describe('a Cellarman round with no commit after a failing merged-tree check (#2057)', () => {
  const OTHER_TIP = 'f'.repeat(40);
  const OTHER_HEAD = 'd'.repeat(40);
  const notOurs = {
    disposition: 'not-this-changes',
    why: 'test/unit/mash.test.ts timed out while loading, and the change does not touch it',
  };

  /** The Cellarman's attempt `attempt`, sent back for the merged tree and started at `prHead`. */
  const round = (attempt: number, tip = baseTip, prHead = FIRST): Event[] => [
    scheduledAttempt('implement', attempt, mergedCheckRoute(prHead, tip)),
    startedAttempt('implement', attempt, prHead),
  ];

  const built: Event[] = [...head, ...tested, ...implemented];

  /** His second round, sent back for the first failure of the check on the merged tree. */
  const failedOnce: Event[] = [...built, baseChecked('b1', FIRST), ...round(2)];

  /** The check that failed before, failing again: another run, so another tail. */
  const sameCheck = { ...mergedFailure, durationMs: 1200, tail: 'not ok 2 - subtracts\n# fail 1' };

  /**
   * That round answered, and a third sent back for the failure `reading` of the merged tree with
   * `tip` and `prHead`.
   */
  const failedAgain = (tip = baseTip, prHead = FIRST, reading = sameCheck): Event[] => [
    ...failedOnce,
    succeededWithOutput('implement', 2, FIRST, {
      status: 'done',
      summary: SUMMARY,
      dispositions: [notOurs],
    }),
    baseChecked('b1', prHead, tip, { failed: reading }),
    ...round(3, tip, prHead),
  ];

  it('a Cellarman round a merged-tree check sent back ends done with no commit when it answers the failure not-this-changes', () => {
    const ending = settle(failedOnce, 2, [notOurs]);
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });

  it('a Cellarman round a merged-tree check sent back a second time on the same tree still stops when it commits nothing', () => {
    const ending = settle(failedAgain(), 3, [notOurs]);
    assert.deepEqual(ending, stoppedSince(FIRST));
  });

  it('goes on when the earlier merged-tree failure on that tree was of another check', () => {
    const lint = { ...sameCheck, check: 'lint' as const, command: 'npm run lint' };
    const ending = settle(failedAgain(baseTip, FIRST, lint), 3, [notOurs]);
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });

  it('goes on when the earlier merged-tree failure of that head was with another tip of the base', () => {
    const ending = settle(failedAgain(OTHER_TIP), 3, [notOurs]);
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });

  it('goes on when the earlier merged-tree failure with that tip of the base was of another head', () => {
    const ending = settle(failedAgain(baseTip, OTHER_HEAD), 3, [notOurs]);
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });

  it('goes on when the earlier merged-tree failure of that head and tip was of another pull request', () => {
    const other = 'https://github.com/acme/api/pull/99';
    const events: Event[] = [
      ...built,
      baseChecked('b1', FIRST, baseTip, { failed: sameCheck }, other),
      baseChecked('b1', FIRST),
      ...round(2),
    ];
    const ending = settle(events, 2, [notOurs]);
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });

  it('goes on in a retry of the round a merged-tree check sent back', () => {
    const retried: Event[] = [
      ...failedOnce,
      failedBrewerAttempt('implement', 2),
      retriedAttempt('implement', 3),
      startedAttempt('implement', 3, FIRST),
    ];
    const ending = settle(retried, 3, [notOurs]);
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });

  it('stops when it says nothing of the merged-tree failure and committed nothing', () => {
    assert.deepEqual(settle(failedOnce, 2), stoppedSince(FIRST));
  });

  it('stops when it marks the merged-tree failure fixed and committed nothing', () => {
    const ending = settle(failedOnce, 2, [{ disposition: 'fixed' }]);
    assert.deepEqual(ending, stoppedSince(FIRST));
  });

  it('stops when it dismisses the merged-tree failure, which no rerun follows', () => {
    const dismissed = { disposition: 'dismissed', why: 'it is a flaky test' };
    assert.deepEqual(settle(failedOnce, 2, [dismissed]), stoppedSince(FIRST));
  });

  it('stops when the record of the failed merged-tree check is not there', () => {
    const unrecorded = [...built, ...round(2)];
    assert.deepEqual(settle(unrecorded, 2, [notOurs]), stoppedSince(FIRST));
  });
});
