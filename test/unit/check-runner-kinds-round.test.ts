// The red proof of a test kind in a Gauger round the Cellarman's findings route sent back, and a
// kind's run that wrote no coverage report: a slow test is never taken on trust, and a run that ran
// no test is a load error as a module's is. Through an injected git, maps, report paths and process
// runner.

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
const kindCoverage = '.foedrum/tmp/integration.lcov';
const baseCommit = 'a'.repeat(40);
const roundStart = 'd'.repeat(40);
const deadlineAt = '2026-10-18T12:30:00.000Z';
const ref = { batchId: '12-1', stepId: 'red', attempt: 1 };

const ordered: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'nip', reason: 'l' }),
];
const redStarted = attemptStartedAt('red', 1, 'b'.repeat(40)).slice(0, 2);
const firstRound = attemptStartedAt('gauge', 1, baseCommit, {
  output: { tests: ['adds two numbers'], regressionTests: [] },
});
const sentBack = attemptStartedAt('gauge', 2, roundStart, {
  route: { from: 'implement', why: 'findings' },
});

/** The first round: a new test of the test check. */
const firstDiff = [
  'diff --git a/test/unit/add.test.ts b/test/unit/add.test.ts',
  '--- /dev/null',
  '+++ b/test/unit/add.test.ts',
  '@@ -0,0 +1,3 @@',
  "+test('adds two numbers', () => {",
  '+  assert.equal(add(1, 2), 3);',
  '+});',
  '',
].join('\n');

/** The second round: a line of an older test of the kind, which the base holds. */
const roundDiff = [
  'diff --git a/test/integration/old.test.ts b/test/integration/old.test.ts',
  '--- a/test/integration/old.test.ts',
  '+++ b/test/integration/old.test.ts',
  '@@ -2 +2 @@',
  '-  assert.equal(merge(1), 1);',
  "+  assert.equal(merge(1), 1, 'merges');",
  '',
].join('\n');

/** The same round, edited in a file of the test check instead. */
const unitRoundDiff = roundDiff.replaceAll('test/integration/old', 'test/unit/old');

const moduleMap: MapRead = {
  kind: 'map',
  map: {
    derivedFrom: { globs: ['**/package.json'], paths: ['package.json'] },
    modules: [
      {
        name: 'api',
        code: ['src/**'],
        tests: { paths: ['test/unit/**'] },
        testReport: { format: 'tap', path: 'test.tap' },
        coverage: 'none',
        kinds: [
          {
            kind: 'integration',
            paths: ['test/integration/**/*.test.ts'],
            coverage: { format: 'lcov', path: kindCoverage },
          },
        ],
      },
    ],
  },
};

const answer = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });
/** A passing run that places its one test in a line of the older test file no round added. */
const passingTap = [
  'TAP version 13',
  'ok 1 - adds two numbers',
  '  ---',
  "  location: 'test/unit/old.test.ts:1:1'",
  '  ...',
  '1..1',
  '',
].join('\n');

const setup = ({
  roundAnswer = roundDiff,
  kindExit = 0,
  /** What the test map's report lookup says of the kind's coverage path at its `call`th lookup. */
  coverage = (_call: number): { paths: string[] } | { refused: string } => ({
    paths: [`${redTree}/${kindCoverage}`],
  }),
} = {}) => {
  const ran: string[] = [];
  let looked = 0;
  const git: Git = (_cwd, args) => {
    if (args.includes('--diff-filter=D')) return Promise.resolve(answer(''));
    if (args[0] === 'ls-tree') {
      return Promise.resolve(answer('test/integration/old.test.ts\0test/unit/old.test.ts\0'));
    }
    if (args[0] === 'merge-base') return Promise.resolve(answer(''));
    // `git diff <from> <to> --`: the round's change starts where its worktree did.
    if (args.at(-3) === roundStart) return Promise.resolve(answer(roundAnswer));
    // The first round's own change ends at the tip its attempt recorded.
    if (args.at(-2) === tipOf(1)) return Promise.resolve(answer(firstDiff));
    return Promise.resolve(answer(firstDiff + roundAnswer));
  };
  const checks: StepChecks = {
    find: (recipe, stepId) => (recipe === 'nip' && stepId === 'red' ? ['test'] : undefined),
    any: () => true,
    proves: (recipe, stepId) => (recipe === 'nip' && stepId === 'red' ? 'gauge' : undefined),
    redProof: (recipe) => (recipe === 'nip' ? { id: 'red', of: 'gauge' } : undefined),
  };
  const runner = createCheckRunner({
    state: () => fold([...ordered, ...firstRound, ...sentBack, ...redStarted]),
    checks,
    repositoryChecks: () => ({
      build: null,
      typecheck: null,
      lint: null,
      format: null,
      test: 'npm test',
      kinds: { integration: 'npm run test:integration -- {files}' },
    }),
    testReport: () => ({ format: 'tap' }),
    exec: (line) => {
      ran.push(line);
      const exitCode = line.startsWith('npm run test:integration') ? kindExit : 0;
      return Promise.resolve({ exitCode, stdout: '', stderr: '', output: '' });
    },
    git,
    clone: () => '/work/acme.api/clone.git',
    reports: {
      clear: () => {},
      read: (file): OutDocRead =>
        file === testTap ? { kind: 'text', text: passingTap } : { kind: 'missing' },
    },
    env: { base: {}, forced: {} },
    clock: () => new Date('2026-10-18T12:00:00.000Z'),
    platform: 'linux',
    testMap: {
      at: async () => moduleMap,
      reports: (pattern) => (pattern === kindCoverage ? coverage(looked++) : { paths: [testTap] }),
      realPath: (path) => path,
      isFolder: () => false,
      manifests: async () => ({ kind: 'fresh' }),
      touched: async () => ({ paths: [] }),
    },
    cellarman: (_recipe: string, stepId: string) => stepId === 'implement',
  });
  const ended = runner.start({
    ref,
    limits: { outDoc: { file: 'out.md', schema: undefined as never } },
  }).ended;
  return { ended, ran };
};

const reasonOf = (end: { ending: { kind: string; reason?: string; summary?: string } }): string =>
  end.ending.reason ?? end.ending.summary ?? assert.fail(JSON.stringify(end.ending));

describe('createCheckRunner: a kind in the red proof of a round sent back (#1175)', () => {
  it("proves a round that only edited an older test of a kind by passing when the kind's run passes", async () => {
    const { ended, ran } = setup({ kindExit: 0 });
    const end = await ended;
    assert.equal(ran.filter((line) => line.includes('test:integration')).length, 1, ran.join('|'));
    assert.deepEqual(end.ending, { kind: 'succeeded', output: { shownBy: ['adds two numbers'] } });
  });

  it("proves a round that only edited an older test of a kind when the kind's run fails", async () => {
    const { ended } = setup({ kindExit: 1 });
    const end = await ended;
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
  });

  it('still proves a round that only edited an older test of the test check by passing: regression test', async () => {
    const { ended, ran } = setup({ roundAnswer: unitRoundDiff });
    const end = await ended;
    assert.deepEqual(end.ending, { kind: 'succeeded', output: { shownBy: ['adds two numbers'] } });
    assert.deepEqual(
      ran.filter((line) => line.includes('test:integration')),
      [],
    );
  });
});

describe("createCheckRunner: a kind's run in a red proof that wrote no coverage report (#1175)", () => {
  it('refuses the step as a load error, naming the run and the path, though the run failed', async () => {
    const { ended } = setup({ kindExit: 1, coverage: () => ({ paths: [] }) });
    const end = await ended;
    const reason = reasonOf(end);
    assert.match(reason, /load, compile, import or collection error/);
    assert.ok(reason.includes(`wrote no coverage report at ${kindCoverage}`), reason);
  });

  it('is Stuck when the kind coverage path cannot be looked for after the run, naming the run', async () => {
    // The lookup that cleared the path before the run answered; the one after the run refuses.
    const { ended } = setup({
      kindExit: 1,
      coverage: (call) =>
        call === 0 ? { paths: [`${redTree}/${kindCoverage}`] } : { refused: 'too many files' },
    });
    const end = await ended;
    assert.equal(end.ending.kind, 'blocked');
    const reason = reasonOf(end);
    assert.ok(reason.includes('cannot be looked for: too many files'), reason);
    assert.ok(reason.includes('npm run test:integration'), reason);
  });
});
