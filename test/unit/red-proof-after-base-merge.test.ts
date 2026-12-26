// The red proof of a Gauger round that started with a merge of the base (#2124): what the merge
// brought in is not the round's change, so a round that only updates an older test is still proven
// by passing. The check runner with an injected git that answers the first-parent line, the diffs
// and the files; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { baseMergeKey } from '../../src/engine/base-merge.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { MergeResult } from '../../src/schemas/store.ts';
import type { Git } from '../../src/workspace/git.ts';
import { gitOnHistory, lineOf, type Parents } from '../helpers/commit-history.ts';
import { eventBuilders } from '../helpers/events.ts';
import { attemptStartedAt, tipOf } from '../helpers/gauge-attempts.ts';
import { gitAnswer, orderedBatch, proveRedStep } from '../helpers/red-proof-runner.ts';

const baseCommit = 'a'.repeat(40);
/** Where the round started: the Cellarman's code. */
const codeAt = 'd'.repeat(40);
/** The tip of main the round merged, and the merge commit. */
const mainTip = 'e'.repeat(40);
const mergedAt = 'f'.repeat(40);

const header = [
  'diff --git a/test/old.test.mjs b/test/old.test.mjs',
  '--- a/test/old.test.mjs',
  '+++ b/test/old.test.mjs',
];
const firstDiff = [...header, '@@ -1,0 +2 @@', "+it('adds two numbers', () => {});", ''].join('\n');
/** The round's own change: an assertion of an older test updated. */
const ownDiff = [...header, '@@ -3 +3 @@', '-  assert.ok(old);', '+  assert.ok(updated);', ''].join(
  '\n',
);
/** A test file only main has. */
const mainTest = 'test/main.test.mjs';
/**
 * The same with main's change to the code and the test file main brought, which holds a skipped
 * test, as a diff from before the merge reads it.
 */
const withMainDiff = [
  ownDiff,
  'diff --git a/src/add.mjs b/src/add.mjs',
  '--- a/src/add.mjs',
  '+++ b/src/add.mjs',
  '@@ -1 +1 @@',
  '-export const add = 1;',
  '+export const add = 2;',
  `diff --git a/${mainTest} b/${mainTest}`,
  'new file mode 100644',
  '--- /dev/null',
  `+++ b/${mainTest}`,
  '@@ -0,0 +1 @@',
  "+it.skip('waits for main', () => {});",
  '',
].join('\n');

/** The round's change of the test file only main has. */
const mainTestDiff = ownDiff.replaceAll('test/old.test.mjs', mainTest);

/**
 * The test check's report, with the skipped test of main's file at its line: counted as the step's
 * own change, that skip on a line the diff adds refuses the round.
 */
const tap = [
  'TAP version 13',
  'ok 1 - adds two numbers',
  'ok 2 - waits for main # SKIP',
  '  ---',
  `  location: '${mainTest}:1:1'`,
  '  ...',
  '1..2',
  '',
].join('\n');

const refusal =
  'the red proof of step gauge failed: no test fails, so none shows the behaviour missing';

/**
 * The red proof of a second Gauger round the Cellarman's findings sent back, with the merge `merge`
 * in the ledger before an attempt of `step`; the git `lines` its first-parent line with the merge
 * when it is asked, or fails to. The round's change since the merge is `own`.
 */
const prove = async (
  merge: MergeResult,
  {
    step = 'gauge',
    lines = true,
    own = ownDiff,
  }: { step?: string; lines?: boolean; own?: string } = {},
) => {
  const ref = { batchId: '12-1', stepId: step, attempt: 2 };
  const events = [
    ...orderedBatch,
    ...attemptStartedAt('gauge', 1, baseCommit, {
      output: { tests: ['adds two numbers'], regressionTests: [] },
    }),
    ...attemptStartedAt('implement', 2, tipOf(1)),
    ...attemptStartedAt('gauge', 2, codeAt, { route: { from: 'implement', why: 'findings' } }),
    eventBuilders['effect.applied']({
      key: effectKey.encode(baseMergeKey(ref)),
      result: merge,
    }),
    ...attemptStartedAt('red', 1, 'b'.repeat(40)).slice(0, 2),
  ];
  let walked = 0;
  const reading: Git = (_cwd, args) => {
    if (args[0] === 'rev-list') {
      walked += 1;
      if (!lines) {
        return Promise.resolve({ code: 128, stdout: '', stderr: 'fatal: bad object\n' });
      }
      return Promise.resolve(
        gitAnswer(
          args.includes(`${codeAt}..${tipOf(2)}`)
            ? `${tipOf(2)} ${mergedAt}\n${mergedAt} ${codeAt} ${mainTip}\n`
            : `${tipOf(1)} ${baseCommit}\n`,
        ),
      );
    }
    if (args[0] === 'ls-tree') {
      const brought = args.includes(mergedAt) ? `${mainTest}\0` : '';
      return Promise.resolve(gitAnswer(`test/old.test.mjs\0${brought}`));
    }
    if (args.includes('--diff-filter=D')) return Promise.resolve(gitAnswer(''));
    const from = args.at(-3);
    if (from === mergedAt) return Promise.resolve(gitAnswer(own));
    if (from === codeAt) return Promise.resolve(gitAnswer(withMainDiff));
    return Promise.resolve(gitAnswer(firstDiff));
  };
  // The red attempt's branch, which the base merged on its line is asked of, and main's tip.
  const line = lineOf(
    baseCommit,
    tipOf(1),
    codeAt,
    mergedAt,
    tipOf(2),
    'refs/heads/foedrum/12-1/red/1',
  );
  const history: Parents = { ...line, [mainTip]: baseCommit };
  const { git } = gitOnHistory(history, reading);
  const end = await proveRedStep({
    events,
    git,
    tap,
    cellarman: (_recipe, stepId) => stepId === 'implement',
  });
  return { ending: end.ending, walked };
};

const proven = { kind: 'succeeded', output: { shownBy: ['adds two numbers'] } };

describe('the red proof of a round that merged main at its start (#2124)', () => {
  it('reads the round after a clean merge, not what main brought in', async () => {
    const { ending } = await prove({ base: mainTip, merged: mergedAt });
    assert.deepEqual(ending, proven);
  });

  it('reads the round after a merge the brewer concluded, not what main brought in', async () => {
    const { ending } = await prove({ base: mainTip, kept: { files: [], more: 0 } });
    assert.deepEqual(ending, proven);
  });

  it('proves by passing a round that updates a test file the merge brought in', async () => {
    const { ending } = await prove({ base: mainTip, merged: mergedAt }, { own: mainTestDiff });
    assert.deepEqual(ending, proven);
  });

  it('walks no first-parent line when the merge had nothing to merge', async () => {
    const { ending, walked } = await prove({ base: mainTip }, { lines: false });
    assert.equal(walked, 0);
    assert.deepEqual(ending, { kind: 'failed', retryable: false, reason: refusal });
  });

  it('walks no first-parent line for a merge before another step', async () => {
    const { ending, walked } = await prove(
      { base: mainTip, merged: mergedAt },
      { step: 'implement', lines: false },
    );
    assert.equal(walked, 0);
    assert.deepEqual(ending, { kind: 'failed', retryable: false, reason: refusal });
  });

  it('blocks on the environment when git cannot say where the merge lies', async () => {
    const { ending } = await prove({ base: mainTip, merged: mergedAt }, { lines: false });
    assert.deepEqual(ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: 'the commits of step gauge cannot be read: fatal: bad object',
    });
  });
});

/** The round's own commit, made before it merged main. */
const ownCommit = '9'.repeat(40);
/** After the merge, the round added a test to the test file main brought. */
const addedOnMain = [
  `diff --git a/${mainTest} b/${mainTest}`,
  `--- a/${mainTest}`,
  `+++ b/${mainTest}`,
  '@@ -1,0 +2 @@',
  "+it('adds on main', () => {});",
  '',
].join('\n');

/** The red proof of a round that updated an older test, merged main, then edited main's test file. */
const proveMergedMidway = async () => {
  const ref = { batchId: '12-1', stepId: 'gauge', attempt: 2 };
  const events = [
    ...orderedBatch,
    ...attemptStartedAt('gauge', 1, baseCommit, {
      output: { tests: ['adds two numbers'], regressionTests: [] },
    }),
    ...attemptStartedAt('implement', 2, tipOf(1)),
    ...attemptStartedAt('gauge', 2, codeAt, { route: { from: 'implement', why: 'findings' } }),
    eventBuilders['effect.applied']({
      key: effectKey.encode(baseMergeKey(ref)),
      result: { base: mainTip, merged: mergedAt },
    }),
    ...attemptStartedAt('red', 1, 'b'.repeat(40)).slice(0, 2),
  ];
  const reading: Git = (_cwd, args) => {
    if (args[0] === 'rev-list') {
      return Promise.resolve(
        gitAnswer(
          args.includes(`${codeAt}..${tipOf(2)}`)
            ? `${tipOf(2)} ${mergedAt}\n${mergedAt} ${ownCommit} ${mainTip}\n${ownCommit} ${codeAt}\n`
            : `${tipOf(1)} ${baseCommit}\n`,
        ),
      );
    }
    if (args[0] === 'ls-tree') return Promise.resolve(gitAnswer('test/old.test.mjs\0'));
    // Only the older test file is there where the round started: main's came with the merge.
    if (args.includes(`${codeAt}:test/old.test.mjs`)) {
      return Promise.resolve(gitAnswer("it('adds two numbers', () => {});\n"));
    }
    if (args.includes(`${codeAt}:${mainTest}`)) {
      return Promise.resolve({ code: 128, stdout: '', stderr: 'fatal: path does not exist\n' });
    }
    if (args.includes('--diff-filter=D')) return Promise.resolve(gitAnswer(''));
    const from = args.at(-3);
    if (from === mergedAt) return Promise.resolve(gitAnswer(addedOnMain));
    if (from === codeAt) return Promise.resolve(gitAnswer(ownDiff));
    return Promise.resolve(gitAnswer(firstDiff));
  };
  const line = lineOf(
    baseCommit,
    tipOf(1),
    codeAt,
    ownCommit,
    mergedAt,
    tipOf(2),
    'refs/heads/foedrum/12-1/red/1',
  );
  const { git } = gitOnHistory({ ...line, [mainTip]: baseCommit }, reading);
  const end = await proveRedStep({
    events,
    git,
    tap: 'TAP version 13\nok 1 - adds two numbers\nok 2 - adds on main\n1..2\n',
    cellarman: (_recipe, stepId) => stepId === 'implement',
  });
  return end.ending;
};

/** A test file the first round edited, which is not there where the second round starts. */
const goneTest = 'test/gone.test.mjs';

describe('the red proof of a sent-back round over a test file its start lacks', () => {
  it('blocks on a listed test file the round did not change, rather than read it as empty', async () => {
    const events = [
      ...orderedBatch,
      ...attemptStartedAt('gauge', 1, baseCommit, {
        output: { tests: ['adds two numbers'], regressionTests: [] },
      }),
      ...attemptStartedAt('implement', 2, tipOf(1)),
      ...attemptStartedAt('gauge', 2, codeAt, { route: { from: 'implement', why: 'findings' } }),
      ...attemptStartedAt('red', 1, 'b'.repeat(40)).slice(0, 2),
    ];
    const reading: Git = (_cwd, args) => {
      if (args[0] === 'ls-tree') return Promise.resolve(gitAnswer('test/old.test.mjs\0'));
      if (args.includes(`${codeAt}:test/old.test.mjs`)) {
        return Promise.resolve(gitAnswer("it('adds two numbers', () => {});\n"));
      }
      if (args.includes(`${codeAt}:${goneTest}`)) {
        return Promise.resolve({ code: 128, stdout: '', stderr: 'fatal: path does not exist\n' });
      }
      if (args.includes('--diff-filter=D')) return Promise.resolve(gitAnswer(''));
      const own = args.at(-3) === codeAt;
      return Promise.resolve(
        gitAnswer(own ? ownDiff : firstDiff.replaceAll('test/old.test.mjs', goneTest)),
      );
    };
    const { git } = gitOnHistory(
      lineOf(baseCommit, tipOf(1), codeAt, tipOf(2), 'refs/heads/foedrum/12-1/red/1'),
      reading,
    );
    const end = await proveRedStep({
      events,
      git,
      tap: 'TAP version 13\nok 1 - adds two numbers\n1..1\n',
      cellarman: (_recipe, stepId) => stepId === 'implement',
    });
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: `${goneTest} at ${codeAt} cannot be read: fatal: path does not exist`,
    });
  });
});

describe('the red proof of a round that merged main midway', () => {
  it('a test file a merge brought in and the round edited does not block the step', async () => {
    assert.deepEqual(await proveMergedMidway(), proven);
  });
});
