// The red proof of a Gauger round on the Cellarman's code that replaced a line the first round
// added, through the check runner: which step's findings route sent the round decides
// whether the correction is proven by passing, on an injected process runner and git.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { OutDocRead } from '../../src/brewers/claude-runner.ts';
import { createCheckRunner } from '../../src/checks/check-runner.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import { fold } from '../../src/engine/fold.ts';
import type { StepChecks } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import { gitOnHistory, lineOf, type Parents } from '../helpers/commit-history.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { attemptStartedAt, tipOf } from '../helpers/gauge-attempts.ts';

const redTree = '/work/acme.api/attempts/12-1/red/1';
const testTap = `${redTree}/test.tap`;
const baseCommit = 'a'.repeat(40);
/** Where the round started: the Cellarman's code, which the first round's tip is not. */
const codeAt = 'd'.repeat(40);
const ref = { batchId: '12-1', stepId: 'red', attempt: 1 };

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
  output: { tests: ['adds two numbers'], regressionTests: [] },
});

/** The first round: a test added to the older test file the base holds. */
const firstDiff = [
  'diff --git a/test/old.test.mjs b/test/old.test.mjs',
  '--- a/test/old.test.mjs',
  '+++ b/test/old.test.mjs',
  '@@ -3,0 +4,3 @@',
  "+test('adds two numbers', () => {",
  '+  assert.equal(add(1, 2), 3);',
  '+});',
  '',
].join('\n');

/** The second round: it replaces the assertion the first round added, and adds no test. */
const correctionDiff = [
  'diff --git a/test/old.test.mjs b/test/old.test.mjs',
  '--- a/test/old.test.mjs',
  '+++ b/test/old.test.mjs',
  '@@ -5 +5 @@',
  '-  assert.equal(add(1, 2), 3);',
  '+  assert.equal(add(1, 2), 4);',
  '',
].join('\n');

/** The same line changed, and a test the run places in it: the round added a test. */
const tapAt = (line: number): string =>
  [
    'TAP version 13',
    'ok 1 - adds two numbers',
    '  ---',
    `  location: 'test/old.test.mjs:${line}:1'`,
    '  ...',
    '1..1',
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

const answer = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });

/** The red proof of a second round that started at `codeAt`, sent back by a findings route of `from`. */
const proveSentBackBy = (from: string, tap = tapAt(1)) => {
  const events = [
    ...ordered,
    ...firstRound,
    ...attemptStartedAt('gauge', 2, codeAt, { route: { from, why: 'findings' } }),
    ...redStarted,
  ];
  const reading: Git = (_cwd, args) => {
    if (args.some((arg) => arg.startsWith(`${codeAt}:`))) return Promise.resolve(answer(''));
    if (args.includes('--diff-filter=D')) return Promise.resolve(answer(''));
    if (args[0] === 'ls-tree') return Promise.resolve(answer('README.md\0test/old.test.mjs\0'));
    if (args.at(-3) === codeAt) return Promise.resolve(answer(correctionDiff));
    return Promise.resolve(answer(firstDiff));
  };
  const history = lineOf(baseCommit, tipOf(1), codeAt, tipOf(2)) as Parents;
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
    cellarman: (_recipe: string, stepId: string) => stepId === 'implement',
    testsTaster: (_recipe: string, stepId: string) => stepId === 'taste-tests',
  });
  return runner.start({ ref, limits: { outDoc: { file: 'out.md', schema: undefined as never } } })
    .ended;
};

const refusal =
  'the red proof of step gauge failed: no test fails, so none shows the behaviour missing';

describe('the red proof of a round on code that replaced a line the first round added (ADR 1798f)', () => {
  it("proves a round the Cellarman's findings sent back by passing, naming the first round's red tests", async () => {
    const end = await proveSentBackBy('implement');
    assert.deepEqual(end.ending, { kind: 'succeeded', output: { shownBy: ['adds two numbers'] } });
  });

  for (const from of ['mutants']) {
    it(`refuses the same round when the findings of step ${from}, which is not the Cellarman's, sent it back`, async () => {
      const end = await proveSentBackBy(from);
      assert.deepEqual(end.ending, { kind: 'failed', retryable: false, reason: refusal });
    });
  }

  it('proves the same round when the Taster of the tests, which reads it next, sent it back', async () => {
    const end = await proveSentBackBy('taste-tests');
    assert.deepEqual(end.ending, { kind: 'succeeded', output: { shownBy: ['adds two numbers'] } });
  });

  it('a round another taster sent that removes a first-round line is refused', async () => {
    const end = await proveSentBackBy('taste');
    assert.deepEqual(end.ending, { kind: 'failed', retryable: false, reason: refusal });
  });

  it("refuses a round the Cellarman's findings sent back that replaced the line and added a test", async () => {
    const end = await proveSentBackBy('implement', tapAt(5));
    assert.deepEqual(end.ending, { kind: 'failed', retryable: false, reason: refusal });
  });
});
