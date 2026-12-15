// What the red proof of a Gauger round a mutant step sent back (ADR 1897) does around the scratch
// trees it runs the survivors in: it needs the runner's `tree`, and runs the tests the step changed
// when the repository names a `testFiles` line. Through the check runner, on an injected process
// runner, git and scratch tree.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { OutDocRead } from '../../src/brewers/claude-runner.ts';
import { createCheckRunner } from '../../src/checks/check-runner.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import { fold } from '../../src/engine/fold.ts';
import type { StepChecks } from '../../src/engine/recipe-files.ts';
import type { Event, MutantRecord } from '../../src/schemas/events.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import type { CommitTree } from '../../src/workspace/merge-tree-git.ts';
import { gitOnHistory, lineOf } from '../helpers/commit-history.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { attemptStartedAt, tipOf } from '../helpers/gauge-attempts.ts';

const baseCommit = 'a'.repeat(40);
const roundStart = tipOf(1);
const roundTip = tipOf(2);
const deadlineAt = '2026-10-18T12:30:00.000Z';
const redTree = '/work/acme.api/attempts/12-1/red/1';
const code = 'export const add = (a, b) => a + b;\n';

const survivor: MutantRecord = {
  file: 'src/add.mjs',
  line: 1,
  description: 'add subtracts',
  original: 'export const add = (a, b) => a + b;',
  replacement: 'export const add = (a, b) => a - b;',
  verdict: { kind: 'survived' },
  durationMs: 0,
};

const brett = { batchId: '12-1', stepId: 'mutants', attempt: 1 };
const events: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', reason: 'l' }),
  ...attemptStartedAt('gauge', 1, baseCommit, {
    output: { tests: ['adds two numbers'], regressionTests: [] },
  }),
  eventBuilders['step.scheduled']({ ...brett, deadlineAt }),
  eventBuilders['step.started']({
    ...brett,
    worktree: {
      repo: 'acme/api',
      path: '/work/acme.api/attempts/12-1/mutants/1',
      branch: 'foedrum/12-1/mutants/1',
      commit: roundStart,
    },
  }),
  eventBuilders['step.finished']({
    ...brett,
    outcome: { kind: 'failed', retryable: false, reason: 'blocked (findings): a mutant survived' },
    mutants: [survivor],
  }),
  ...attemptStartedAt('gauge', 2, roundStart, { route: { from: 'mutants', why: 'findings' } }),
  ...attemptStartedAt('red', 1, roundTip).slice(0, 2),
];

const roundDiff = [
  'diff --git a/test/old.test.mjs b/test/old.test.mjs',
  '--- a/test/old.test.mjs',
  '+++ b/test/old.test.mjs',
  '@@ -3,0 +4,3 @@',
  "+test('adds negatives', () => {",
  '+  assert.ok(true);',
  '+});',
  '',
].join('\n');

const olderAtStart = "test('adds two numbers', () => {\n  assert.equal(add(1, 2), 3);\n});\n";

const moduleMap: MapRead = {
  kind: 'map',
  map: {
    derivedFrom: { globs: ['**/package.json'], paths: ['package.json'] },
    modules: [
      {
        name: 'api',
        code: ['src/**'],
        tests: { paths: ['test/**'] },
        testReport: { format: 'tap', path: 'test.tap' },
        coverage: 'none',
      },
    ],
  },
};

/** A run of both tests, the new one failing when the tree holds the survivor's edit. */
const tapOf = (mutated: boolean): string =>
  [
    'TAP version 13',
    'ok 1 - adds two numbers',
    ...(mutated
      ? [
          'not ok 2 - adds negatives',
          '  ---',
          "  location: 'test/old.test.mjs:4:1'",
          "  code: 'ERR_ASSERTION'",
          '  ...',
        ]
      : ['ok 2 - adds negatives']),
    '1..2',
    '',
  ].join('\n');

const answer = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });

const proven = async ({
  withTree,
  testFiles,
  ran = [],
}: {
  /** Whether the runner is given a scratch tree. */
  withTree: boolean;
  testFiles?: string;
  /** What each run executed: the folder and the line. */
  ran?: { cwd: string; line: string }[];
}) => {
  const reading: Git = (_cwd, args) => {
    if (args[0] === 'cat-file') return Promise.resolve(answer(code));
    const startRead = args.find((arg) => arg.startsWith(`${roundStart}:`));
    if (startRead !== undefined) return Promise.resolve(answer(olderAtStart));
    if (args.includes('--diff-filter=D')) return Promise.resolve(answer(''));
    if (args[0] === 'ls-tree') return Promise.resolve(answer('README.md\0test/old.test.mjs\0'));
    return Promise.resolve(answer(roundDiff));
  };
  const { git } = gitOnHistory(lineOf(baseCommit, tipOf(1), roundTip), reading);
  const checks: StepChecks = {
    find: (recipe, stepId) => (recipe === 'nip' && stepId === 'red' ? ['test'] : undefined),
    any: () => true,
    proves: (recipe, stepId) => (recipe === 'nip' && stepId === 'red' ? 'gauge' : undefined),
    redProof: (recipe) => (recipe === 'nip' ? { id: 'red', of: 'gauge' } : undefined),
  };
  const mutatedTrees = new Set<string>();
  const scratch: CommitTree = async (_commit, use, options = {}) => {
    const path = `/scratch/${mutatedTrees.size + 1}`;
    if (options.edit !== undefined) mutatedTrees.add(path);
    return use(path);
  };
  const tapIn = (folder: string): string =>
    tapOf(!folder.startsWith(redTree) && [...mutatedTrees].some((own) => folder.startsWith(own)));
  const runner = createCheckRunner({
    state: () => fold(events),
    checks,
    repositoryChecks: () => ({
      build: null,
      typecheck: null,
      lint: null,
      format: null,
      test: 'npm test',
      ...(testFiles === undefined ? {} : { testFiles }),
    }),
    testReport: () => ({ format: 'tap' }),
    exec: (line, _args, { cwd }) => {
      ran.push({ cwd, line });
      return Promise.resolve({
        exitCode: tapIn(cwd).includes('not ok') ? 1 : 0,
        stdout: '',
        stderr: '',
        output: '',
      });
    },
    git,
    clone: () => '/work/acme.api/clone.git',
    reports: {
      clear: () => {},
      read: (file): OutDocRead =>
        file.endsWith('/test.tap')
          ? { kind: 'text', text: tapIn(file.slice(0, -'/test.tap'.length)) }
          : { kind: 'missing' },
    },
    env: { base: {}, forced: {} },
    clock: () => new Date('2026-10-18T12:00:00.000Z'),
    platform: 'linux',
    testMap: {
      at: async () => moduleMap,
      reports: (pattern, root) => ({ paths: pattern === 'test.tap' ? [`${root}/test.tap`] : [] }),
      realPath: (path) => path,
      isFolder: () => false,
      manifests: async () => ({ kind: 'fresh' }),
      touched: async () => ({ paths: [] }),
    },
    cellarman: (_recipe, stepId) => stepId === 'implement',
    ...(withTree ? { tree: () => scratch } : {}),
  });
  return runner.start({
    ref: { batchId: '12-1', stepId: 'red', attempt: 1 },
    limits: { outDoc: { file: 'out.md', schema: undefined as never } },
  }).ended;
};

describe('the red proof of a Gauger round a mutant step sent back, around its scratch trees (ADR 1897)', () => {
  it('proves the round when the runner has a scratch tree, and stops naming the survivor when it has none', async () => {
    const withTree = await proven({ withTree: true });
    assert.equal(withTree.ending.kind, 'succeeded', JSON.stringify(withTree.ending));
    const without = await proven({ withTree: false });
    assert.equal(without.ending.kind, 'failed');
    if (without.ending.kind !== 'failed') return;
    assert.match(without.ending.reason, /src\/add\.mjs:1/);
    assert.match(without.ending.reason, /add subtracts/);
  });

  it('runs the survivor over the test files the step changed when the repository names testFiles', async () => {
    const ran: { cwd: string; line: string }[] = [];
    const end = await proven({ withTree: true, testFiles: 'npm test -- {files}', ran });
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
    const scratchRuns = ran.filter(({ cwd }) => cwd.startsWith('/scratch/'));
    assert.equal(scratchRuns.length, 1, JSON.stringify(ran));
    assert.match(scratchRuns[0]?.line ?? '', /^npm test -- (\S+ )*test\/old\.test\.mjs( \S+)*$/);
  });
});
