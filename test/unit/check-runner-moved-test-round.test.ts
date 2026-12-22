// The red proof of a Gauger round a route sent back that moves a passing test unchanged into a new
// file, through the check runner. The injected git answers the diffs and the files at the round's
// start; the TAP report places no passing test, as node's does.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Git } from '../../src/workspace/git.ts';
import { gitOnHistory, lineOf, type Parents } from '../helpers/commit-history.ts';
import { attemptStartedAt, tipOf } from '../helpers/gauge-attempts.ts';
import { gitAnswer, orderedBatch, proveRedStep } from '../helpers/red-proof-runner.ts';

const baseCommit = 'a'.repeat(40);
/** Where a round on code started: the Cellarman's code, which the first round's tip is not. */
const codeAt = 'd'.repeat(40);

const merges = ["test('merges', () => {", '  assert.equal(merge(1), 1);', '});'];
const adds = ["test('adds two numbers', () => {", '  assert.equal(add(1, 2), 3);', '});'];

const newFile = (path: string, lines: readonly string[]): string =>
  [
    `diff --git a/${path} b/${path}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${path}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
    '',
  ].join('\n');

/** The first round: a new test file. */
const firstDiff = newFile('test/add.test.mjs', adds);

/** The test of the older file the base holds, moved into a new file. */
const moveDiff = [
  'diff --git a/test/old.test.mjs b/test/old.test.mjs',
  '--- a/test/old.test.mjs',
  '+++ b/test/old.test.mjs',
  '@@ -1,3 +0,0 @@',
  ...merges.map((line) => `-${line}`),
  newFile('test/new.test.mjs', merges),
].join('\n');

/** A new support file of a test area, which holds no test. */
const helperDiff = newFile('test/helpers/sum.mjs', ['export const sum = 1;']);

const tapOf = (...names: string[]): string =>
  [
    'TAP version 13',
    ...names.map((name, at) => `ok ${at + 1} - ${name}`),
    `1..${names.length}`,
    '',
  ].join('\n');

/** The red proof of a round that started at `start`, sent back by the findings route of `from`. */
const proveRound = ({
  from = 'implement',
  start = codeAt,
  roundDiff = moveDiff,
  tap = tapOf('merges', 'adds two numbers'),
}) => {
  const events = [
    ...orderedBatch,
    ...attemptStartedAt('gauge', 1, baseCommit, {
      output: { tests: ['adds two numbers'], regressionTests: [] },
    }),
    ...attemptStartedAt('gauge', 2, start, { route: { from, why: 'findings' } }),
    ...attemptStartedAt('red', 1, 'b'.repeat(40)).slice(0, 2),
  ];
  const reading: Git = (_cwd, args) => {
    const read = args.find((arg) => arg.startsWith(`${start}:`));
    if (read !== undefined) {
      const lines = read.endsWith('test/old.test.mjs') ? merges : adds;
      return Promise.resolve(gitAnswer(`${lines.join('\n')}\n`));
    }
    if (args.includes('--diff-filter=D')) return Promise.resolve(gitAnswer(''));
    if (args[0] === 'ls-tree') return Promise.resolve(gitAnswer('README.md\0test/old.test.mjs\0'));
    if (args.at(-3) === start) return Promise.resolve(gitAnswer(roundDiff));
    if (args.at(-2) === tipOf(1)) return Promise.resolve(gitAnswer(firstDiff));
    return Promise.resolve(gitAnswer(firstDiff + roundDiff));
  };
  const history =
    start === codeAt
      ? lineOf(baseCommit, tipOf(1), codeAt, tipOf(2))
      : lineOf(baseCommit, tipOf(1), tipOf(2));
  const { git } = gitOnHistory(history as Parents, reading);
  return proveRedStep({
    events,
    git,
    tap,
    cellarman: (_recipe, stepId) => stepId === 'implement',
  });
};

const proven = { kind: 'succeeded', output: { shownBy: ['adds two numbers'] } };
const refused = {
  kind: 'failed',
  retryable: false,
  reason: 'the red proof of step gauge failed: no test fails, so none shows the behaviour missing',
};

describe('the red proof of a round that moves a test into a new file', () => {
  for (const from of ['implement', 'taste-tests', 'mutants']) {
    it(`proves such a round on code by passing when the findings of step ${from} sent it back`, async () => {
      const end = await proveRound({ from });
      assert.deepEqual(end.ending, proven);
    });
  }

  it('proves such a round on code that also moves shared setup into a new support file', async () => {
    const end = await proveRound({ roundDiff: moveDiff + helperDiff });
    assert.deepEqual(end.ending, proven);
  });

  it('refuses such a round when it did not start on code', async () => {
    const end = await proveRound({ start: tipOf(1) });
    assert.deepEqual(end.ending, refused);
  });

  it('refuses a round on code that only adds a support file, which moves no test', async () => {
    // Only the batch's own test runs: a report naming `merges` here would count it as added.
    const end = await proveRound({ roundDiff: helperDiff, tap: tapOf('adds two numbers') });
    assert.deepEqual(end.ending, refused);
  });
});
