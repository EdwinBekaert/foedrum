// A Gauger's `done` with no commit, settled with the limits the plan gives his round on the default
// deep-brew recipe: it succeeds in every round of his, since the red proof after it and the
// Taster of his tests judge what he left, while a brewer that is neither the Gauger nor the
// Cellarman is still held to a commit, and a count git could not make still stops the batch.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type AttemptFacts,
  type CommitsSeen,
  settleAttempt,
} from '../../src/engine/brewer-runner.ts';
import type { Event } from '../../src/schemas/events.ts';
import {
  foundFindingsAttempt,
  scheduledAttempt,
  startedAttempt,
  succeededAttempt,
} from '../helpers/commit-round-events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';
import { stepLimits } from '../helpers/step-limits.ts';

const BASE = 'a'.repeat(40);
const TESTS = 'b'.repeat(40);
const FIRST = 'c'.repeat(40);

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

/** The Cellarman's first round, which committed FIRST, and the Finer that follows it. */
const implemented: Event[] = [
  scheduledAttempt('implement', 1),
  startedAttempt('implement', 1, TESTS),
  succeededAttempt('implement', 1, FIRST),
];

/** The batch at the Gauger's second round, which started on the code FIRST that `sender` stopped. */
const sentBack = (sender: 'mutants' | 'taste'): Event[] => [
  ...head,
  ...tested,
  ...implemented,
  scheduledAttempt('mutants', 1),
  startedAttempt('mutants', 1, FIRST),
  ...(sender === 'mutants'
    ? [foundFindingsAttempt('mutants', 1)]
    : [
        succeededAttempt('mutants', 1),
        scheduledAttempt('taste', 1),
        startedAttempt('taste', 1, FIRST),
        foundFindingsAttempt('taste', 1),
      ]),
  scheduledAttempt('gauge', 2, { from: sender, why: 'findings' }),
  startedAttempt('gauge', 2, FIRST),
];

/** The batch at the Gauger's first round, which started at BASE. */
const firstRound: Event[] = [
  ...head,
  scheduledAttempt('gauge', 1),
  startedAttempt('gauge', 1, BASE),
];

const SUMMARY = 'The tests already kill it';

const gaugeDoc = outDoc({
  status: 'done',
  summary: SUMMARY,
  tests: [],
  regressionTests: [],
  assumptions: [],
});

/** The end of `stepId`'s attempt `attempt` that said `doc`, with what git said of its commits. */
const settle = (
  events: readonly Event[],
  stepId: string,
  attempt: number,
  commits: CommitsSeen,
  doc = gaugeDoc,
) => {
  const seen: AttemptFacts = {
    exit: { kind: 'exited', code: 0 },
    outDoc: doc,
    commits,
    denials: 0,
    deniedTools: [],
    turns: 3,
  };
  return settleAttempt(seen, stepLimits(events, stepId, attempt));
};

const none: CommitsSeen = { kind: 'counted', count: 0 };

describe('a Gauger round with no commit', () => {
  for (const sender of ['mutants', 'taste'] as const) {
    it(`succeeds when it started on the code the findings of ${sender} stopped`, () => {
      const ending = settle(sentBack(sender), 'gauge', 2, none);
      assert.deepEqual(ending, {
        kind: 'succeeded',
        output: {
          status: 'done',
          summary: SUMMARY,
          assumptions: [],
          tests: [],
          regressionTests: [],
        },
      });
    });
  }

  it('succeeds in his first round, where the red proof that follows finds no failing test', () => {
    const ending = settle(firstRound, 'gauge', 1, none);
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });

  it('regression test: succeeds with a commit, as it does for any done with one', () => {
    const ending = settle(sentBack('mutants'), 'gauge', 2, { kind: 'counted', count: 1 });
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });

  it('regression test: stops on the environment when git could not count the commits', () => {
    const uncounted: CommitsSeen = { kind: 'uncounted', reason: 'git exited with 128' };
    assert.deepEqual(settle(sentBack('mutants'), 'gauge', 2, uncounted), {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: `the commits since ${FIRST.slice(0, 7)} were not counted: git exited with 128`,
    });
  });

  it('regression test: fails, retryably, when he rewrote the commit his worktree started at', () => {
    assert.deepEqual(settle(sentBack('mutants'), 'gauge', 2, { kind: 'rewritten' }), {
      kind: 'failed',
      retryable: true,
      reason: `the brewer rewrote ${FIRST.slice(0, 7)}, the commit its worktree started at`,
    });
  });
});

describe('a Cellarman round with no commit, whose commits git could not count', () => {
  const implementing: Event[] = [
    ...head,
    ...tested,
    scheduledAttempt('implement', 1),
    startedAttempt('implement', 1, TESTS),
  ];
  const done = outDoc({ status: 'done', summary: SUMMARY, assumptions: [] });

  it('regression test: stops on the environment', () => {
    const uncounted: CommitsSeen = { kind: 'uncounted', reason: 'git exited with 128' };
    assert.deepEqual(settle(implementing, 'implement', 1, uncounted, done), {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: `the commits since ${TESTS.slice(0, 7)} were not counted: git exited with 128`,
    });
  });

  it('regression test: fails, retryably, when he rewrote the commit his worktree started at', () => {
    assert.deepEqual(settle(implementing, 'implement', 1, { kind: 'rewritten' }, done), {
      kind: 'failed',
      retryable: true,
      reason: `the brewer rewrote ${TESTS.slice(0, 7)}, the commit its worktree started at`,
    });
  });
});

describe('a Finer round with no commit', () => {
  const fining: Event[] = [
    ...head,
    ...tested,
    ...implemented,
    scheduledAttempt('fine', 1),
    startedAttempt('fine', 1, FIRST),
  ];
  const change = { file: 'src/slug.ts', line: 4, why: 'slugOf repeated toSlug; it now calls it' };

  it('regression test: is still the divergence stop when it lists changes and committed none', () => {
    const listed = outDoc({ status: 'done', summary: 'Fined', changes: [change], assumptions: [] });
    assert.deepEqual(settle(fining, 'fine', 1, none, listed), {
      kind: 'blocked',
      blockerKind: 'divergence',
      summary: `the out doc says done, but the brewer made no commit since ${FIRST.slice(0, 7)}: Fined`,
    });
  });
});
