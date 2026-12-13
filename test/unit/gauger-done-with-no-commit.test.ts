// A Gauger's `done` with no commit, settled with the limits the plan gives his round on the default
// deep-brew recipe: it succeeds in a round no route sent back, since the red proof after it and the
// Taster of his tests judge what he left. A round Brett's survivors or a Taster's findings sent
// back answers each finding or commits. A brewer that is neither the Gauger nor the Cellarman is
// still held to a commit, and a count git could not make still stops the batch.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type AttemptFacts,
  type CommitsSeen,
  settleAttempt,
} from '../../src/engine/brewer-runner.ts';
import type { Event, OpenFinding } from '../../src/schemas/events.ts';
import { countCommits } from '../../src/workspace/attempt-commits-git.ts';
import { graphGit } from '../helpers/attempt-graph-git.ts';
import { baseMerge } from '../helpers/base-merge.ts';
import {
  foundFindingsAttempt,
  roundRef,
  scheduledAttempt,
  startedAttempt,
  succeededAttempt,
} from '../helpers/commit-round-events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';
import { stepLimits } from '../helpers/step-limits.ts';
import { survivedAdd } from '../helpers/survivor-claims.ts';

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

/** The finding Brett's surviving mutant `survivedAdd` is recorded with, at the mutant's place. */
const survivorFinding = {
  file: survivedAdd.file,
  line: survivedAdd.line,
  severity: 'major',
  why: 'the tests let add subtract',
  introduced: true,
  confidence: 0.9,
} as const;

/** The Taster's finding, about a place other than the survivor's. */
const tasteFinding = {
  file: 'src/slug.ts',
  line: 9,
  severity: 'major',
  why: 'slugOf keeps a trailing dash',
  introduced: true,
  confidence: 0.9,
} as const;

/** The finding `sender` stopped the batch with. */
const findingOf = (sender: 'mutants' | 'taste') =>
  sender === 'mutants' ? survivorFinding : tasteFinding;

/**
 * The batch at the Gauger's second round, which started on the code FIRST that `sender` stopped
 * with its findings, `more` besides the one it found when given.
 */
const sentBack = (sender: 'mutants' | 'taste', more: readonly OpenFinding[] = []): Event[] => [
  ...head,
  ...tested,
  ...implemented,
  scheduledAttempt('mutants', 1),
  startedAttempt('mutants', 1, FIRST),
  ...(sender === 'mutants'
    ? [
        eventBuilders['step.finished']({
          ...roundRef('mutants', 1),
          outcome: {
            kind: 'failed',
            retryable: false,
            reason: 'blocked (findings): the tests let a mutant survive',
          },
          findings: { kept: [survivorFinding, ...more], more: 0 },
          mutants: [survivedAdd],
        }),
      ]
    : [
        succeededAttempt('mutants', 1),
        scheduledAttempt('taste', 1),
        startedAttempt('taste', 1, FIRST),
        foundFindingsAttempt('taste', 1, [tasteFinding, ...more]),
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

/** The Gauger's out doc with `dispositions` beside the contract's fields. */
const answering = (dispositions: readonly Record<string, unknown>[]) =>
  outDoc({
    status: 'done',
    summary: SUMMARY,
    tests: [],
    regressionTests: [],
    assumptions: [],
    dispositions,
  });

/** The stop of a `done` with no commit since FIRST: a divergence a human sees. */
const stoppedAtFirst = {
  kind: 'blocked',
  blockerKind: 'divergence',
  summary: `the out doc says done, but the brewer made no commit since ${FIRST.slice(0, 7)}: ${SUMMARY}`,
};

/** A dismissal of `finding` at its place. */
const dismissing = (finding: { file: string; line: number }) => ({
  disposition: 'dismissed',
  file: finding.file,
  line: finding.line,
  why: 'the code refuses it before the test',
});

describe('a Gauger round no route sent back, with no commit', () => {
  it('succeeds in his first round, where the red proof that follows finds no failing test', () => {
    const ending = settle(firstRound, 'gauge', 1, none);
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

  it('regression test: stops when it marks a finding fixed and committed nothing', () => {
    const doc = answering([{ disposition: 'fixed' }]);
    assert.deepEqual(settle(firstRound, 'gauge', 1, none, doc), {
      ...stoppedAtFirst,
      summary: `the out doc says done, but the brewer made no commit since ${BASE.slice(0, 7)}: ${SUMMARY}`,
    });
  });
});

describe('a Gauger round a route sent back, with no commit', () => {
  for (const sender of ['mutants', 'taste'] as const) {
    it(`stops when it answers none of the findings of ${sender}`, () => {
      assert.deepEqual(settle(sentBack(sender), 'gauge', 2, none), stoppedAtFirst);
    });

    it(`stops when it dismisses one of two findings of ${sender}`, () => {
      const second = { ...tasteFinding, file: 'src/other.ts', line: 3 };
      const doc = answering([dismissing(findingOf(sender))]);
      assert.deepEqual(settle(sentBack(sender, [second]), 'gauge', 2, none, doc), stoppedAtFirst);
    });

    it(`stops when its dismissal names another place than the finding of ${sender}`, () => {
      const finding = findingOf(sender);
      const doc = answering([dismissing({ file: finding.file, line: finding.line + 1 })]);
      assert.deepEqual(settle(sentBack(sender), 'gauge', 2, none, doc), stoppedAtFirst);
    });

    it(`regression test: succeeds when it dismisses the finding of ${sender} at its place`, () => {
      const doc = answering([dismissing(findingOf(sender))]);
      const ending = settle(sentBack(sender), 'gauge', 2, none, doc);
      assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
    });
  }

  it('regression test: succeeds when it dismisses each of two findings of the Taster', () => {
    const second = { ...tasteFinding, file: 'src/other.ts', line: 3 };
    const doc = answering([dismissing(tasteFinding), dismissing(second)]);
    const ending = settle(sentBack('taste', [second]), 'gauge', 2, none, doc);
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });

  it('regression test: succeeds when it marks the survivor fixed and names the test file that catches it', () => {
    const { file, line } = survivorFinding;
    const doc = answering([{ disposition: 'fixed', file, line, test: 'test/unit/add.test.ts' }]);
    const ending = settle(sentBack('mutants'), 'gauge', 2, none, doc);
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });

  it('regression test: stops when it marks the survivor fixed and names no test file', () => {
    const { file, line } = survivorFinding;
    const doc = answering([{ disposition: 'fixed', file, line }]);
    assert.deepEqual(settle(sentBack('mutants'), 'gauge', 2, none, doc), stoppedAtFirst);
  });

  it('regression test: stops when it marks a finding of the Taster fixed, which no test file catches', () => {
    const { file, line } = tasteFinding;
    const doc = answering([{ disposition: 'fixed', file, line, test: 'test/unit/slug.test.ts' }]);
    assert.deepEqual(settle(sentBack('taste'), 'gauge', 2, none, doc), stoppedAtFirst);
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

describe('a round that starts with the merge of a recorded base tip, and commits nothing of its own (#319)', () => {
  const BASE_TIP = 'e'.repeat(40);
  const MERGED = 'f'.repeat(40);
  const OWN = 'd'.repeat(40);
  const clone = '/work/acme.api/clone.git';
  const branch = 'foedrum/b1/round/2';

  /**
   * What the count says of a round that started at `since`, whose worktree the engine merged the
   * recorded base tip into, with the round's own commit on top when `own`.
   */
  const counted = (since: string, own = false) => {
    const graph = {
      [since]: { parents: [] },
      [BASE_TIP]: { parents: [since] },
      [MERGED]: { parents: [since, BASE_TIP] },
      [OWN]: { parents: [MERGED] },
    };
    const { git } = graphGit(graph, { [`refs/heads/${branch}`]: own ? OWN : MERGED });
    return countCommits(git)(clone, branch, since, [baseMerge(BASE_TIP, MERGED)]);
  };

  /**
   * What the count says of a round that started at `since` and committed, as his only commit, a merge
   * of the recorded base tip of his own, which resolved nothing (`git merge -s ours`): the engine's
   * merge of that tip, recorded, is on another attempt's branch.
   */
  const countedOnBrewersMerge = (since: string) => {
    const brewers = '9'.repeat(40);
    const graph = {
      [since]: { parents: [] },
      [BASE_TIP]: { parents: [since] },
      [MERGED]: { parents: [since, BASE_TIP] },
      [brewers]: { parents: [since, BASE_TIP] },
    };
    const { git } = graphGit(graph, { [`refs/heads/${branch}`]: brewers });
    return countCommits(git)(clone, branch, since, [baseMerge(BASE_TIP, MERGED)]);
  };

  /** As `counted`, on a base whose recorded tip is a pull-request merge of its own. */
  const countedOnPullRequestBase = (since: string, own = false) => {
    const pullRequest = '8'.repeat(40);
    const graph = {
      [since]: { parents: [] },
      [pullRequest]: { parents: [since] },
      [BASE_TIP]: { parents: [since, pullRequest] },
      [MERGED]: { parents: [since, BASE_TIP] },
      [OWN]: { parents: [MERGED] },
    };
    const { git } = graphGit(graph, { [`refs/heads/${branch}`]: own ? OWN : MERGED });
    return countCommits(git)(clone, branch, since, [baseMerge(BASE_TIP, MERGED)]);
  };

  const fining: Event[] = [
    ...head,
    ...tested,
    ...implemented,
    scheduledAttempt('fine', 1),
    startedAttempt('fine', 1, FIRST),
  ];
  const change = { file: 'src/slug.ts', line: 4, why: 'slugOf repeated toSlug; it now calls it' };
  const listed = outDoc({ status: 'done', summary: 'Fined', changes: [change], assumptions: [] });
  const nothing = outDoc({
    status: 'done',
    summary: 'Nothing to simplify',
    unchanged: 'Already simple',
    assumptions: [],
  });

  it('stops a Finer that lists changes and committed none, as the divergence it is', async () => {
    assert.deepEqual(settle(fining, 'fine', 1, await counted(FIRST), listed), {
      kind: 'blocked',
      blockerKind: 'divergence',
      summary: `the out doc says done, but the brewer made no commit since ${FIRST.slice(0, 7)}: Fined`,
    });
  });

  it('succeeds a Finer that says there was nothing to simplify, the merge being no change of his', async () => {
    const ending = settle(fining, 'fine', 1, await counted(FIRST), nothing);
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });

  it('lets a Finer end blocked with nothing to change, the merge being no change of his', async () => {
    const unchanged = outDoc({
      status: 'blocked',
      blockerKind: 'unchanged',
      summary: 'Nothing to change',
      assumptions: [],
    });
    assert.deepEqual(settle(fining, 'fine', 1, await counted(FIRST), unchanged), {
      kind: 'blocked',
      blockerKind: 'unchanged',
      summary: 'Nothing to change',
    });
  });

  it('stops a Gauger who marks a finding fixed and committed nothing but the merge', async () => {
    const doc = answering([{ disposition: 'fixed' }]);
    assert.deepEqual(
      settle(sentBack('mutants'), 'gauge', 2, await counted(FIRST), doc),
      stoppedAtFirst,
    );
  });

  it('regression test: succeeds a Gauger who dismisses the finding of Brett and committed nothing but the merge', async () => {
    const doc = answering([dismissing(survivorFinding)]);
    const ending = settle(sentBack('mutants'), 'gauge', 2, await counted(FIRST), doc);
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });

  it('regression test: succeeds a Finer whose own commit follows the merge', async () => {
    const ending = settle(fining, 'fine', 1, await counted(FIRST, true), listed);
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });

  it('regression test: fails a Finer, retryably, who says there was nothing to simplify and committed after the merge', async () => {
    const ending = settle(fining, 'fine', 1, await counted(FIRST, true), nothing);
    assert.equal(ending.kind, 'failed', JSON.stringify(ending));
    assert.equal(ending.kind === 'failed' && ending.retryable, true);
  });

  it('succeeds a Finer whose own commit follows the merge of a base tip that is a pull-request merge', async () => {
    const ending = settle(fining, 'fine', 1, await countedOnPullRequestBase(FIRST, true), listed);
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });

  it('fails a Finer, retryably, who says there was nothing to simplify and committed after the merge of a base tip that is a pull-request merge', async () => {
    const ending = settle(fining, 'fine', 1, await countedOnPullRequestBase(FIRST, true), nothing);
    assert.equal(ending.kind, 'failed', JSON.stringify(ending));
    assert.equal(ending.kind === 'failed' && ending.retryable, true);
  });

  it('succeeds a Finer who says there was nothing to simplify, the merge of a base tip that is a pull-request merge being no change of his', async () => {
    const ending = settle(fining, 'fine', 1, await countedOnPullRequestBase(FIRST), nothing);
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });

  it('succeeds a Finer whose own merge of a recorded base tip, which the engine did not make and which resolved nothing, is his only commit: it is his, whatever its combined diff', async () => {
    const ending = settle(fining, 'fine', 1, await countedOnBrewersMerge(FIRST), listed);
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });

  it('fails a Finer, retryably, who says there was nothing to simplify and committed his own merge of a recorded base tip', async () => {
    const ending = settle(fining, 'fine', 1, await countedOnBrewersMerge(FIRST), nothing);
    assert.equal(ending.kind, 'failed', JSON.stringify(ending));
    assert.equal(ending.kind === 'failed' && ending.retryable, true);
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
