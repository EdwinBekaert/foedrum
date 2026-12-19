// The red proof of a Gauger round a route sent back that renames or rewrites the tests the first
// round added, through the check runner: a renamed test is an edited one, not an added test, so a
// round on code that adds no net test call is proven by passing. The injected git answers the diffs
// and the files at the round's start; the TAP report places no passing test, as node's does.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { OutDocRead } from '../../src/brewers/claude-runner.ts';
import { createCheckRunner } from '../../src/checks/check-runner.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import { fold } from '../../src/engine/fold.ts';
import type { StepChecks } from '../../src/engine/recipe-files.ts';
import type { Event, ScheduleRoute } from '../../src/schemas/events.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import { gitOnHistory, lineOf, type Parents } from '../helpers/commit-history.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { attemptStartedAt, tipOf } from '../helpers/gauge-attempts.ts';

const redTree = '/work/acme.api/attempts/12-1/red/1';
const testTap = `${redTree}/test.tap`;
const baseCommit = 'a'.repeat(40);
/** Where a round on code started: the Cellarman's code, which the first round's tip is not. */
const codeAt = 'd'.repeat(40);
const ref = { batchId: '12-1', stepId: 'red', attempt: 1 };

const firstTests = [
  'adds a verdict recipe the question lacks',
  'adds it to a question of two options',
];

const ordered: Event[] = [
  eventBuilders['batch.ordered']({
    batchId: '12-1',
    order: { issue: 12 },
    routeBy: '2026-10-18T12:30:00.000Z',
  }),
  recipeChosenBy.label({ batchId: '12-1', reason: 'l' }),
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

const answer = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });

/** The red proof of a second round that started at `start`, sent back by `route`, which changed `roundDiff`. */
const proveRound = (options: {
  route: ScheduleRoute;
  start: string;
  roundDiff: string;
  tap: string;
}) => {
  const { route, start, roundDiff, tap } = options;
  const events = [
    ...ordered,
    ...firstRound,
    ...attemptStartedAt('gauge', 2, start, { route }),
    ...redStarted,
  ];
  const reading: Git = (_cwd, args) => {
    if (args.some((arg) => arg.startsWith(`${start}:`)))
      return Promise.resolve(answer(textAtStart));
    if (args.includes('--diff-filter=D')) return Promise.resolve(answer(''));
    if (args[0] === 'ls-tree') return Promise.resolve(answer('README.md\0test/old.test.mjs\0'));
    if (args.at(-3) === start) return Promise.resolve(answer(roundDiff));
    return Promise.resolve(answer(firstDiff));
  };
  const history = (
    start === codeAt
      ? lineOf(baseCommit, tipOf(1), codeAt, tipOf(2))
      : lineOf(baseCommit, tipOf(1), tipOf(2))
  ) as Parents;
  const { git } = gitOnHistory(history, reading);
  const checks: StepChecks = {
    find: (recipe, stepId) => (recipe === 'nip' && stepId === 'red' ? ['test'] : undefined),
    any: () => true,
    proves: (recipe, stepId) => (recipe === 'nip' && stepId === 'red' ? 'gauge' : undefined),
    redProof: (recipe) => (recipe === 'nip' ? { id: 'red', of: 'gauge' } : undefined),
  };
  const runner = createCheckRunner({
    state: () => fold(events),
    checks,
    repositoryChecks: () => ({
      build: null,
      typecheck: null,
      lint: null,
      format: null,
      test: 'npm test',
    }),
    testReport: () => ({ format: 'tap' }),
    exec: () => Promise.resolve({ exitCode: 1, stdout: '', stderr: '', output: '' }),
    git,
    clone: () => '/work/acme.api/clone.git',
    reports: {
      clear: () => {},
      read: (file): OutDocRead =>
        file === testTap ? { kind: 'text', text: tap } : { kind: 'missing' },
    },
    env: { base: {}, forced: {} },
    clock: () => new Date('2026-10-18T12:00:00.000Z'),
    platform: 'linux',
    testMap: {
      at: async () => moduleMap,
      reports: (pattern) => ({ paths: pattern === 'test.tap' ? [testTap] : [] }),
      realPath: (path) => path,
      isFolder: () => false,
      manifests: async () => ({ kind: 'fresh' }),
      touched: async () => ({ paths: [] }),
    },
    cellarman: (_recipe: string, stepId: string) => stepId === 'implement' || stepId === 'fine',
  });
  return runner.start({ ref, limits: { outDoc: { file: 'out.md', schema: undefined as never } } })
    .ended;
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
