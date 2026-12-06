// A green that runs after one that passed (ADR 1477): its uncovered-line check narrows to the lines
// the round added only when its tests were narrowed to the round, and says so when it cannot read
// the round's change, through an injected git, maps and process runner (ADR 0021).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createCheckRunner } from '../../src/checks/check-runner.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import { fold } from '../../src/engine/fold.ts';
import type { StepChecks } from '../../src/engine/recipe-files.ts';
import { parseLcov } from '../../src/formats/lcov.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Git } from '../../src/workspace/git.ts';
import { attemptBranch, worktreeAttempt } from '../helpers/worktree-attempt-events.ts';

const start = 'a'.repeat(40);
const passedTree = 'c'.repeat(40);
const head = `refs/heads/${attemptBranch('green', 2)}`;
const passed = { kind: 'succeeded', output: null } as const;
const now = new Date('2026-12-06T12:00:00.000Z');

/** The batch's events; its Gauger's out doc names `tests` when given. */
const eventsOf = (tests?: string[]): Event[] => [
  {
    type: 'batch.ordered',
    batchId: '12-1',
    order: { issue: 12 },
    routeBy: '2026-12-06T12:30:00.000Z',
  },
  { type: 'batch.recipe_chosen', batchId: '12-1', recipe: 'pale', reason: 'l', source: 'label' },
  ...worktreeAttempt(
    'gauge',
    1,
    start,
    tests === undefined
      ? passed
      : { kind: 'succeeded', output: { status: 'done', summary: 'Gauged', tests } },
  ),
  ...worktreeAttempt('green', 1, passedTree, passed),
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
  { testChanged, report, tests }: { testChanged?: string; report?: string; tests?: string[] } = {},
) => {
  const git: Git = async (_cwd, args) => {
    if (args.includes('diff')) {
      const text = diffs[args.slice(-3, -1).join('..')];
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
    state: () => fold(eventsOf(tests)),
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
