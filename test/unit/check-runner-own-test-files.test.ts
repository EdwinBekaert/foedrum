// Which Gauger round the check runner proves by passing: only in a runner told which
// steps are the Cellarman's, and a test file counts as the batch's own when any round of the proven
// step added it, not only the first. On an injected process runner and git.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { OutDocRead } from '../../src/brewers/claude-runner.ts';
import { createCheckRunner } from '../../src/checks/check-runner.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import { fold } from '../../src/engine/fold.ts';
import type { StepChecks } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { attemptStartedAt, tipOf } from '../helpers/gauge-attempts.ts';

const redTree = '/work/acme.api/attempts/12-1/red/1';
const testTap = `${redTree}/test.tap`;
const baseCommit = 'a'.repeat(40);
const roundStart = 'd'.repeat(40);
const deadlineAt = '2026-10-18T12:30:00.000Z';
const ref = { batchId: '12-1', stepId: 'red', attempt: 1 };

const ordered: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', reason: 'l' }),
];
const redStarted = attemptStartedAt('red', 1, 'b'.repeat(40)).slice(0, 2);
const firstRound = attemptStartedAt('gauge', 1, baseCommit, {
  output: { tests: ['adds two numbers'], regressionTests: [] },
});
const sentBackBy = (from: string) =>
  attemptStartedAt('gauge', 2, roundStart, { route: { from, why: 'findings' } });
const events: Event[] = [...ordered, ...firstRound, ...sentBackBy('taste-tests'), ...redStarted];

/** A middle round between the first and the judged one, which started at its own commit. */
const middleStart = 'c'.repeat(40);
const threeRounds: Event[] = [
  ...ordered,
  ...firstRound,
  ...attemptStartedAt('gauge', 2, middleStart, {
    route: { from: 'taste-tests', why: 'findings' },
  }),
  ...attemptStartedAt('gauge', 3, roundStart, { route: { from: 'taste-tests', why: 'findings' } }),
  ...redStarted,
];

/** A test file a round added. */
const addedDiff = [
  'diff --git a/test/add.test.mjs b/test/add.test.mjs',
  '--- /dev/null',
  '+++ b/test/add.test.mjs',
  '@@ -0,0 +1,3 @@',
  "+test('adds two numbers', () => {",
  '+  assert.equal(add(1, 2), 3);',
  '+});',
  '',
].join('\n');

/** The first round's change: a test added to a test file the base does not hold, so it is an edit. */
const editedDiff = [
  'diff --git a/test/old.test.mjs b/test/old.test.mjs',
  '--- a/test/old.test.mjs',
  '+++ b/test/old.test.mjs',
  '@@ -3,0 +4,3 @@',
  "+test('adds two numbers', () => {",
  '+  assert.equal(add(1, 2), 3);',
  '+});',
  '',
].join('\n');

/** The judged round: a line added to the test file an earlier round added. */
const roundDiff = [
  'diff --git a/test/add.test.mjs b/test/add.test.mjs',
  '--- a/test/add.test.mjs',
  '+++ b/test/add.test.mjs',
  '@@ -3,0 +4,1 @@',
  '+// a fixture the new code path needs',
  '',
].join('\n');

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

/** A passing run of one test, which the report places in the older line the round did not add. */
const tap = [
  'TAP version 13',
  'ok 1 - adds two numbers',
  '  ---',
  "  location: 'test/add.test.mjs:1:1'",
  '  ...',
  '1..1',
  '',
].join('\n');

const answer = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });

const proved = ({
  cellarman,
  firstAnswer,
  middleAnswer,
  stepAnswer,
  rounds = events,
}: {
  cellarman: StepChecksCellarman | undefined;
  /** The first round's change. */
  firstAnswer: string;
  /** The change of the round between the first and the judged one, when there is one. */
  middleAnswer?: string;
  /** What git answers for any other range, such as one from the first round's start to the last tip; undefined: it refuses. */
  stepAnswer: string | undefined;
  rounds?: Event[];
}) => {
  const git: Git = (_cwd, args) => {
    if (args.includes('--diff-filter=D')) return Promise.resolve(answer(''));
    // The base holds no test file: only the batch's own files can be held.
    if (args[0] === 'ls-tree') return Promise.resolve(answer('README.md\0'));
    if (args[0] === 'merge-base') return Promise.resolve(answer(''));
    if (args.at(-3) === roundStart) return Promise.resolve(answer(roundDiff));
    if (args.at(-2) === tipOf(1)) return Promise.resolve(answer(firstAnswer));
    if (args.at(-3) === middleStart && middleAnswer !== undefined) {
      return Promise.resolve(answer(middleAnswer));
    }
    if (stepAnswer === undefined) {
      return Promise.resolve({ code: 128, stdout: '', stderr: 'fatal: bad revision' });
    }
    return Promise.resolve(answer(stepAnswer));
  };
  const checks: StepChecks = {
    find: (recipe, stepId) => (recipe === 'nip' && stepId === 'red' ? ['test'] : undefined),
    any: () => true,
    proves: (recipe, stepId) => (recipe === 'nip' && stepId === 'red' ? 'gauge' : undefined),
    redProof: (recipe) => (recipe === 'nip' ? { id: 'red', of: 'gauge' } : undefined),
  };
  const runner = createCheckRunner({
    state: () => fold(rounds),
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
    ...(cellarman === undefined ? {} : { cellarman }),
  });
  return runner.start({ ref, limits: { outDoc: { file: 'out.md', schema: undefined as never } } })
    .ended;
};
type StepChecksCellarman = (recipe: string, stepId: string) => boolean;

const refusal =
  'the red proof of step gauge failed: no test fails, so none shows the behaviour missing';

describe('the red proof of a Gauger round a findings route sent back (ADR 0528)', () => {
  it('proves a round that updated the batch’s own test file by passing when told which steps are the Cellarman’s', async () => {
    const end = await proved({
      cellarman: () => false,
      firstAnswer: addedDiff,
      stepAnswer: addedDiff,
    });
    assert.deepEqual(end.ending, {
      kind: 'succeeded',
      output: { shownBy: ['adds two numbers'] },
    });
  });

  it('refuses the same round in a runner that is told no Cellarman, which proves no round by passing', async () => {
    const end = await proved({
      cellarman: undefined,
      firstAnswer: addedDiff,
      stepAnswer: addedDiff,
    });
    assert.deepEqual(end.ending, { kind: 'failed', retryable: false, reason: refusal });
  });

  it('counts a test file a later round added as the batch’s own, though the first round did not add it', async () => {
    // The first round only edited an older test file; the middle round added test/add.test.mjs, and
    // the judged round only updates it. Git knows the rounds' own ranges and no other.
    const end = await proved({
      cellarman: () => false,
      rounds: threeRounds,
      firstAnswer: editedDiff,
      middleAnswer: addedDiff,
      stepAnswer: undefined,
    });
    assert.deepEqual(end.ending, {
      kind: 'succeeded',
      output: { shownBy: ['adds two numbers'] },
    });
  });
});
