// The red proof of a Gauger round a route sent back that renames or rewrites the tests the first
// round added, through the check runner: a renamed test is an edited one, not an added test, so a
// round on code that adds no net test call is proven by passing. The injected git answers the diffs
// and the files at the round's start; the TAP report places no passing test, as node's does.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ScheduleRoute } from '../../src/schemas/events.ts';
import type { Git } from '../../src/workspace/git.ts';
import { gitOnHistory, lineOf, type Parents } from '../helpers/commit-history.ts';
import { attemptStartedAt, tipOf } from '../helpers/gauge-attempts.ts';
import { gitAnswer, orderedBatch, proveRedStep } from '../helpers/red-proof-runner.ts';

const baseCommit = 'a'.repeat(40);
/** Where a round on code started: the Cellarman's code, which the first round's tip is not. */
const codeAt = 'd'.repeat(40);

const firstTests = [
  'adds a verdict recipe the question lacks',
  'adds it to a question of two options',
];

const redStarted = attemptStartedAt('red', 1, 'b'.repeat(40)).slice(0, 2);
const firstRound = attemptStartedAt('gauge', 1, baseCommit, {
  output: { tests: firstTests, regressionTests: [] },
});

/** The first round: two tests added to the older test file the base holds. */
const firstDiff = [
  'diff --git a/test/old.test.mjs b/test/old.test.mjs',
  '--- a/test/old.test.mjs',
  '+++ b/test/old.test.mjs',
  '@@ -3,0 +4,7 @@',
  "+it('adds a verdict recipe the question lacks', () => {",
  "+  assert.deepEqual(choose(['pint']), ['pint', 'infection-check']);",
  '+});',
  '+',
  "+it('adds it to a question of two options', () => {",
  "+  assert.deepEqual(choose(['pint', 'nip']), ['pint', 'nip', 'infection-check']);",
  '+});',
  '',
].join('\n');

/** The file as the round starts: it holds the first round's two tests under their first names. */
const textAtStart = [
  "it('adds a verdict recipe the question lacks', () => {",
  "  assert.deepEqual(choose(['pint']), ['pint', 'infection-check']);",
  '});',
  '',
  "it('adds it to a question of two options', () => {",
  "  assert.deepEqual(choose(['pint', 'nip']), ['pint', 'nip', 'infection-check']);",
  '});',
  '',
].join('\n');

/** The two tests renamed and their cases rewritten with recorded option lists: two openings out, two in. */
const renameHunks = [
  '@@ -4,2 +4,2 @@',
  "-it('adds a verdict recipe the question lacks', () => {",
  "-  assert.deepEqual(choose(['pint']), ['pint', 'infection-check']);",
  "+it('adds infection-check after the options pint and nip', () => {",
  "+  assert.deepEqual(choose(['pint', 'nip']), ['pint', 'nip', 'infection-check']);",
  '@@ -8,2 +8,2 @@',
  "-it('adds it to a question of two options', () => {",
  "-  assert.deepEqual(choose(['pint', 'nip']), ['pint', 'nip', 'infection-check']);",
  "+it('adds infection-check after five options, pint still recommended', () => {",
  "+  assert.deepEqual(choose(['pint', 'nip', 'deep-brew', 'mash']), ['pint', 'nip', 'deep-brew', 'mash', 'infection-check']);",
];

/** The header of a change to the older test file. */
const header = [
  'diff --git a/test/old.test.mjs b/test/old.test.mjs',
  '--- a/test/old.test.mjs',
  '+++ b/test/old.test.mjs',
];

const renamedDiff = [...header, ...renameHunks, ''].join('\n');

/** The same renames, and a third test call the round adds. */
const renamedAndAddedDiff = [
  ...header,
  ...renameHunks,
  '@@ -10,0 +11,3 @@',
  "+it('adds infection-check to an empty question', () => {",
  "+  assert.deepEqual(choose([]), ['infection-check']);",
  '+});',
  '',
].join('\n');

/** Two assertions moved into a helper: no test call goes and none comes. */
const helperDiff = [
  ...header,
  '@@ -3,0 +3,3 @@',
  '+const assertAdds = (options) => {',
  "+  assert.deepEqual(choose(options), [...options, 'infection-check']);",
  '+};',
  '@@ -5 +8 @@',
  "-  assert.deepEqual(choose(['pint']), ['pint', 'infection-check']);",
  "+  assertAdds(['pint']);",
  '',
].join('\n');

/** A run that places none of its passing tests. */
const tapOf = (...names: string[]): string =>
  [
    'TAP version 13',
    ...names.map((name, index) => `ok ${index + 1} - ${name}`),
    `1..${names.length}`,
    '',
  ].join('\n');

const renamedNames = [
  'adds infection-check after the options pint and nip',
  'adds infection-check after five options, pint still recommended',
];

/** The red proof of a second round that started at `start`, sent back by `route`, which changed `roundDiff`. */
const proveRound = (options: {
  route: ScheduleRoute;
  start: string;
  roundDiff: string;
  tap: string;
}) => {
  const { route, start, roundDiff, tap } = options;
  const events = [
    ...orderedBatch,
    ...firstRound,
    ...attemptStartedAt('gauge', 2, start, { route }),
    ...redStarted,
  ];
  const reading: Git = (_cwd, args) => {
    if (args.some((arg) => arg.startsWith(`${start}:`)))
      return Promise.resolve(gitAnswer(textAtStart));
    if (args.includes('--diff-filter=D')) return Promise.resolve(gitAnswer(''));
    if (args[0] === 'ls-tree') return Promise.resolve(gitAnswer('README.md\0test/old.test.mjs\0'));
    if (args.at(-3) === start) return Promise.resolve(gitAnswer(roundDiff));
    return Promise.resolve(gitAnswer(firstDiff));
  };
  const history = (
    start === codeAt
      ? lineOf(baseCommit, tipOf(1), codeAt, tipOf(2))
      : lineOf(baseCommit, tipOf(1), tipOf(2))
  ) as Parents;
  const { git } = gitOnHistory(history, reading);
  return proveRedStep({
    events,
    git,
    tap,
    cellarman: (_recipe, stepId) => stepId === 'implement' || stepId === 'fine',
  });
};

const refusal =
  'the red proof of step gauge failed: no test fails, so none shows the behaviour missing';

describe('the red proof of a round that renames or rewrites the tests the first round added', () => {
  it("proves a round on code that renames the first round's two tests and rewrites their cases by passing, naming the first round's red tests", async () => {
    const end = await proveRound({
      route: { from: 'implement', why: 'findings' },
      start: codeAt,
      roundDiff: renamedDiff,
      tap: tapOf(...renamedNames),
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: { shownBy: firstTests } });
  });

  it('keeps the proof of an added test for the same round when it also adds a third test call: regression test', async () => {
    const end = await proveRound({
      route: { from: 'implement', why: 'findings' },
      start: codeAt,
      roundDiff: renamedAndAddedDiff,
      tap: tapOf(...renamedNames, 'adds infection-check to an empty question'),
    });
    assert.deepEqual(end.ending, { kind: 'failed', retryable: false, reason: refusal });
  });

  it('still refuses a round not on code that rewrites a line the first round added and adds no test call: regression test', async () => {
    const end = await proveRound({
      route: { from: 'fine', why: 'failed' },
      start: tipOf(1),
      roundDiff: helperDiff,
      tap: tapOf(...firstTests),
    });
    assert.deepEqual(end.ending, { kind: 'failed', retryable: false, reason: refusal });
  });
});
