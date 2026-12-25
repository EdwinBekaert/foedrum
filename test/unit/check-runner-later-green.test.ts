// A green that runs after one that passed: its uncovered-line check narrows to the lines
// the round added only when its tests were narrowed to the round, and says so when it cannot read
// the round's change, through an injected git, maps and process runner.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createCheckRunner } from '../../src/checks/check-runner.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import { fold, foldedBatch } from '../../src/engine/fold.ts';
import { unreportedOf } from '../../src/engine/named-tests.ts';
import type { StepChecks } from '../../src/engine/recipe-files.ts';
import { parseLcov } from '../../src/formats/lcov.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Git } from '../../src/workspace/git.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { attemptBranch, worktreeAttempt } from '../helpers/worktree-attempt-events.ts';

const start = 'a'.repeat(40);
const passedTree = 'c'.repeat(40);
const head = `refs/heads/${attemptBranch('green', 2)}`;
const passed = { kind: 'succeeded', output: null } as const;
const now = new Date('2026-12-06T12:00:00.000Z');

const gaugeTip = 'e'.repeat(40);

/**
 * The batch's events; its Gauger's out doc names `tests` when given, and records its tip when its
 * commit is `gauged`. The earlier green's record names `earlier` as not proven when given.
 */
const eventsOf = (tests?: string[], earlier?: string[], gauged?: string): Event[] => [
  eventBuilders['batch.ordered']({
    batchId: '12-1',
    order: { issue: 12 },
    routeBy: '2026-12-06T12:30:00.000Z',
  }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'pale', reason: 'l' }),
  ...worktreeAttempt(
    'gauge',
    1,
    start,
    tests === undefined
      ? passed
      : { kind: 'succeeded', output: { status: 'done', summary: 'Gauged', tests } },
  ).map((event) =>
    gauged !== undefined && event.type === 'step.finished' ? { ...event, tip: gaugeTip } : event,
  ),
  ...worktreeAttempt('green', 1, passedTree, passed).map((event) =>
    earlier !== undefined && event.type === 'step.finished'
      ? { ...event, unreported: { tests: earlier, more: 0 } }
      : event,
  ),
  ...worktreeAttempt('green', 2, 'd'.repeat(40)),
];

const map: MapRead = {
  kind: 'map',
  map: {
    derivedFrom: { globs: ['**/package.json'], paths: [] },
    modules: [
      {
        name: 'calc',
        code: ['src/**'],
        tests: { paths: ['test/**'] },
        testReport: { format: 'tap', path: 'tap.txt' },
        coverage: { format: 'lcov', path: 'lcov.info' },
      },
    ],
  },
};

/** A diff of `file` that adds the lines `at`, each as a hunk of its own. */
const adding = (file: string, ...at: number[]): string =>
  [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    `+++ b/${file}`,
    ...at.flatMap((line) => [`@@ -${line - 1},0 +${line},1 @@`, `+line ${line}`]),
    '',
  ].join('\n');

/**
 * The attempt 2 of green: its tests are `testChanged` when the repository names one; its test
 * report holds `report` when given, and the Gauger named `tests` when given.
 */
const laterGreen = (
  diffs: Record<string, string>,
  {
    testChanged,
    report,
    tests,
    earlier,
    gauged,
  }: {
    testChanged?: string;
    report?: string;
    tests?: string[];
    /** The names the earlier green's record says are not proven. */
    earlier?: string[];
    /** The diff of the Gauger's commit, which any range the diffs do not hold reads as. */
    gauged?: string;
  } = {},
) => {
  const git: Git = async (_cwd, args) => {
    if (args.includes('diff')) {
      // The range stands before the `--`, whatever files the call names after it.
      const stop = args.indexOf('--');
      const text = diffs[args.slice(stop - 2, stop).join('..')] ?? gauged;
      return text === undefined
        ? { code: 128, stdout: '', stderr: 'fatal: bad revision\n' }
        : { code: 0, stdout: text, stderr: '' };
    }
    // Every commit is on the line to the branch: the earlier green's tree is.
    return { code: args[0] === 'merge-base' ? 0 : 1, stdout: '', stderr: '' };
  };
  const stepChecks: StepChecks = {
    find: () => ['test'],
    any: () => true,
    proves: () => undefined,
    redProof: () => (tests === undefined ? undefined : { id: 'red', of: 'gauge' }),
  };
  const lines = { 1: 0, 2: 0, 5: 3 };
  const runner = createCheckRunner({
    state: () => fold(eventsOf(tests, earlier, gauged)),
    checks: stepChecks,
    repositoryChecks: () => ({
      build: null,
      typecheck: null,
      lint: null,
      format: null,
      test: 'npm test',
      ...(testChanged === undefined ? {} : { testChanged }),
    }),
    testReport: () => undefined,
    exec: () => Promise.resolve({ exitCode: 0, stdout: '', stderr: '', output: '' }),
    git,
    clone: () => '/clones/acme.api',
    reports: {
      clear: () => undefined,
      read: () => (report === undefined ? { kind: 'missing' } : { kind: 'text', text: report }),
    },
    env: { base: {}, forced: {} },
    clock: () => now,
    platform: 'linux',
    testMap: {
      at: async () => map,
      reports: (pattern) => ({ paths: [pattern] }),
      coverage: () =>
        parseLcov(
          [
            'SF:src/calc.ts',
            ...Object.entries(lines).map(([line, hits]) => `DA:${line},${hits}`),
            'end_of_record',
          ].join('\n'),
          '/work',
        ),
      realPath: (path) => path,
      isFolder: () => false,
      manifests: async () => ({ kind: 'fresh' }),
    },
  });
  return runner.start({
    ref: { batchId: '12-1', stepId: 'green', attempt: 2 },
    limits: { outDoc: { file: 'out.md', schema: undefined as never } },
  }).ended;
};

describe('createCheckRunner: the uncovered-line check of a green after one that passed (ADR 1477)', () => {
  it("judges every line the batch added when the green ran the repository's full test", async () => {
    // The batch added lines 1–2 and 5, the round line 5 only; no testChanged, so every test ran.
    const end = await laterGreen({
      [`${start}..${head}`]: adding('src/calc.ts', 1, 2, 5),
      [`${passedTree}..${head}`]: adding('src/calc.ts', 5),
    });
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: false,
      reason: '2 changed lines no test runs, all in src/calc.ts: lines 1–2',
    });
  });

  describe('the tests the Gauger named', () => {
    const named = ['adds two numbers'];
    const report = ['TAP version 13', 'ok 1 - subtracts', '1..1', ''].join('\n');
    // Line 5 is covered, so the uncovered-line check passes and the green reaches the names.
    const diffs = {
      [`${start}..${head}`]: adding('src/calc.ts', 5),
      [`${passedTree}..${head}`]: adding('src/calc.ts', 5),
    };

    it('leaves them unread when the green ran only the tests since the passing tree', async () => {
      const end = await laterGreen(diffs, {
        testChanged: 'npm test --since {base}',
        report,
        tests: named,
      });
      assert.deepEqual(end.ending, passed);
      assert.equal(end.unreported, undefined);
    });

    it('reads them when the green ran the repository full test', async () => {
      const end = await laterGreen(diffs, { report, tests: named });
      assert.deepEqual(end.ending, passed);
      assert.deepEqual(end.unreported, { tests: named, more: 0 });
    });
  });

  // A narrowed green compares the names of the test files it ran and keeps the earlier green's record
  // of the rest. What the status comment and the merge brief say is the latest record,
  // so each case reads it once the green has finished.
  describe('the tests the Gauger named, in the test files a green narrowed to the passing tree ran (ADR 1506)', () => {
    const ADDS = 'adds two numbers';
    const SUBTRACTS = 'subtracts two numbers';
    const narrowed = 'npm test --since {base}';
    // The Gauger's commit: ADDS in test/calc.test.ts and SUBTRACTS in test/other.test.ts.
    const gauged = [
      'diff --git a/test/calc.test.ts b/test/calc.test.ts',
      '--- /dev/null',
      '+++ b/test/calc.test.ts',
      '@@ -0,0 +1 @@',
      `+it('${ADDS}', () => {});`,
      'diff --git a/test/other.test.ts b/test/other.test.ts',
      '--- /dev/null',
      '+++ b/test/other.test.ts',
      '@@ -0,0 +1 @@',
      `+it('${SUBTRACTS}', () => {});`,
      '',
    ].join('\n');
    // The fix round changed test/calc.test.ts and src/calc.ts, whose line 5 is covered.
    const round = [
      adding('src/calc.ts', 5),
      'diff --git a/test/calc.test.ts b/test/calc.test.ts',
      '--- a/test/calc.test.ts',
      '+++ b/test/calc.test.ts',
      '@@ -1 +1 @@',
      '-it("old", () => {});',
      '+it("new", () => {});',
      '',
    ].join('\n');
    const diffs = {
      [`${start}..${head}`]: adding('src/calc.ts', 5),
      [`${passedTree}..${head}`]: round,
    };
    /** A TAP report of the tests the green ran, each with the file its report places it in. */
    const ran = (...points: [name: string, file: string][]): string =>
      [
        'TAP version 13',
        ...points.flatMap(([name, file], index) => [
          `ok ${index + 1} - ${name}`,
          '  ---',
          `  location: '${file}:3:1'`,
          '  ...',
        ]),
        `1..${points.length}`,
        '',
      ].join('\n');
    /** The not proven names the status comment would say once the green ended as `end`. */
    const notProven = (
      end: Awaited<ReturnType<typeof laterGreen>>,
      tests: string[],
      earlier?: string[],
    ): string[] | undefined => {
      const finished = eventBuilders['step.finished']({
        batchId: '12-1',
        stepId: 'green',
        attempt: 2,
        at: '2026-12-06T12:00:00.000Z',
        outcome: passed,
        ...(end.unreported === undefined ? {} : { unreported: end.unreported }),
      });
      const state = fold([...eventsOf(tests, earlier, gauged), finished]);
      const found = unreportedOf(foldedBatch(state, '12-1'));
      return found?.unreported.tests.toSorted();
    };

    it('says a named test a fix round renamed is not proven', async () => {
      const tests = [ADDS];
      const end = await laterGreen(diffs, {
        testChanged: narrowed,
        report: ran(['adds numbers', 'test/calc.test.ts']),
        tests,
        gauged,
      });
      assert.deepEqual(end.ending, passed);
      assert.deepEqual(notProven(end, tests), [ADDS]);
    });

    it('clears a not proven test whose file the fix round fixed', async () => {
      const tests = [ADDS];
      const end = await laterGreen(diffs, {
        testChanged: narrowed,
        report: ran([ADDS, 'test/calc.test.ts']),
        tests,
        earlier: [ADDS],
        gauged,
      });
      assert.deepEqual(end.ending, passed);
      assert.equal(notProven(end, tests, [ADDS]), undefined);
    });

    it('says a renamed test is not proven beside the earlier record of one in a file it did not run', async () => {
      const tests = [ADDS, SUBTRACTS];
      const end = await laterGreen(diffs, {
        testChanged: narrowed,
        report: ran(['adds numbers', 'test/calc.test.ts']),
        tests,
        earlier: [SUBTRACTS],
        gauged,
      });
      assert.deepEqual(end.ending, passed);
      assert.deepEqual(notProven(end, tests, [SUBTRACTS]), [ADDS, SUBTRACTS]);
    });

    it('clears one not proven test and keeps the one in the file it did not run', async () => {
      const tests = [ADDS, SUBTRACTS];
      const end = await laterGreen(diffs, {
        testChanged: narrowed,
        report: ran([ADDS, 'test/calc.test.ts']),
        tests,
        earlier: [ADDS, SUBTRACTS],
        gauged,
      });
      assert.deepEqual(end.ending, passed);
      assert.deepEqual(notProven(end, tests, [ADDS, SUBTRACTS]), [SUBTRACTS]);
    });

    it('keeps the earlier record of a not proven test in a file it did not run', async () => {
      const tests = [ADDS, SUBTRACTS];
      const end = await laterGreen(diffs, {
        testChanged: narrowed,
        report: ran([ADDS, 'test/calc.test.ts']),
        tests,
        earlier: [SUBTRACTS],
        gauged,
      });
      assert.deepEqual(end.ending, passed);
      assert.deepEqual(notProven(end, tests, [SUBTRACTS]), [SUBTRACTS]);
    });

    it('keeps an earlier clean record when a named test lives in a file it did not run', async () => {
      const tests = [ADDS, SUBTRACTS];
      const end = await laterGreen(diffs, {
        testChanged: narrowed,
        report: ran([ADDS, 'test/calc.test.ts']),
        tests,
        gauged,
      });
      assert.deepEqual(end.ending, passed);
      assert.equal(notProven(end, tests), undefined);
    });
  });

  it("ends on the environment when the change since the passing green's tree cannot be read", async () => {
    const end = await laterGreen(
      { [`${start}..${head}`]: adding('src/calc.ts', 1, 2, 5) },
      { testChanged: 'npm test --since {base}' },
    );
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary:
        'the change since the tree an earlier green passed cannot be read: fatal: bad revision',
    });
  });
});
