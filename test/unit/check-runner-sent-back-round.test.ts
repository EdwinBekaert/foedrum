// The red proof of a Gauger round the Cellarman's findings route sent back, through the
// check runner: the round's own change, which of its files the base holds, and the first round's
// red tests are read from git and the events, on an injected process runner and git.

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
import { attemptStartedAt, gaugeSentBack, redFailedAt, tipOf } from '../helpers/gauge-attempts.ts';
import { attemptOf, rewoundTo } from '../helpers/rewind-events.ts';

/** The folder of attempt `attempt` of the red step, where its run writes the test report. */
const redTreeOf = (attempt: number): string => `/work/acme.api/attempts/12-1/red/${attempt}`;
const baseCommit = 'a'.repeat(40);
/** Where the second round started: the first round's tip, with no code between the rounds. */
const roundStart = tipOf(1);
/** Where a second round that started on the Cellarman's code started. */
const codeAt = 'd'.repeat(40);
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
const sentBackBy = (from: string, why: 'findings' | 'failed' = 'findings', at = roundStart) =>
  attemptStartedAt('gauge', 2, at, { route: { from, why } });

/** The Gauger's first round: a new test file. */
const wholeDiff = [
  'diff --git a/test/add.test.mjs b/test/add.test.mjs',
  '--- /dev/null',
  '+++ b/test/add.test.mjs',
  '@@ -0,0 +1,3 @@',
  "+test('adds two numbers', () => {",
  '+  assert.equal(add(1, 2), 3);',
  '+});',
  '',
].join('\n');

/** The second round: a line of an older test file the base holds. */
const roundDiff = [
  'diff --git a/test/old.test.mjs b/test/old.test.mjs',
  '--- a/test/old.test.mjs',
  '+++ b/test/old.test.mjs',
  '@@ -2 +2 @@',
  '-  assert.equal(merge(1), 1);',
  "+  assert.equal(merge(1), 1, 'merges');",
  '',
].join('\n');

/** A first round that added a test to the older test file the base holds. */
const firstInOldDiff = [
  'diff --git a/test/old.test.mjs b/test/old.test.mjs',
  '--- a/test/old.test.mjs',
  '+++ b/test/old.test.mjs',
  '@@ -3,0 +4,3 @@',
  "+test('adds two numbers', () => {",
  '+  assert.equal(add(1, 2), 3);',
  '+});',
  '',
].join('\n');

/** A second round that weakened the assertion the first round added. */
const rewriteDiff = [
  'diff --git a/test/old.test.mjs b/test/old.test.mjs',
  '--- a/test/old.test.mjs',
  '+++ b/test/old.test.mjs',
  '@@ -5 +5 @@',
  '-  assert.equal(add(1, 2), 3);',
  '+  assert.ok(true);',
  '',
].join('\n');

/** A first round that also deleted a test file, which leaves no line of it to keep. */
const firstWithDeletionDiff = [
  'diff --git a/test/gone.test.mjs b/test/gone.test.mjs',
  'deleted file mode 100644',
  '--- a/test/gone.test.mjs',
  '+++ /dev/null',
  '@@ -1 +0,0 @@',
  "-test('was here', () => {});",
  firstInOldDiff,
].join('\n');

/** A second round that also added a test file, which has no earlier lines to rewrite. */
const roundWithNewFileDiff = [
  roundDiff,
  'diff --git a/test/new.test.mjs b/test/new.test.mjs',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/test/new.test.mjs',
  '@@ -0,0 +1 @@',
  "+test('is new', () => {});",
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

/** A passing run of one test, which a report places at `line` of `file`, by default the older one. */
const tapAt = (line: number, name = 'adds two numbers', file = 'test/old.test.mjs'): string =>
  [
    'TAP version 13',
    `ok 1 - ${name}`,
    '  ---',
    `  location: '${file}:${line}:1'`,
    '  ...',
    '1..1',
    '',
  ].join('\n');
/** The run, which places its test in a line the round did not add. */
const green = tapAt(1);
/** The same run, which places its test in the line the round added. */
const placedInRound = tapAt(2);
/** A passing run of tests, as node writes it: no test has a location, as only a failing one has. */
const unplacedOf = (...names: string[]): string =>
  [
    'TAP version 13',
    ...names.map((name, index) => `ok ${index + 1} - ${name}`),
    `1..${names.length}`,
    '',
  ].join('\n');
/** The same run, which places its test nowhere. */
const unplaced = unplacedOf('adds two numbers');

/** The older test file at the round's start, whose one test does not quote `adds two numbers`. */
const olderAtStart = ["test('merges', () => {", '  assert.equal(merge(1), 1);', '});', ''].join(
  '\n',
);
/** The older test file at the round's start, quoting both names the run reports, in `quote`. */
const olderQuotingBoth = (quote = "'"): string =>
  [
    `test(${quote}merges${quote}, () => {`,
    '  assert.equal(merge(1), 1);',
    '});',
    `test(${quote}adds two numbers${quote}, () => {`,
    '  assert.equal(add(1, 2), 3);',
    '});',
    '',
  ].join('\n');
/** The batch's own test file at the round's start, whose one test is none the run reports. */
const unrelatedAtStart = [
  "test('subtracts', () => {",
  '  assert.equal(sub(3, 1), 2);',
  '});',
  '',
].join('\n');
/** The batch's own test file at the round's start, as its first round added it. */
const ownAtStart = [
  "test('adds two numbers', () => {",
  '  assert.equal(add(1, 2), 3);',
  '});',
  '',
].join('\n');

/** A round that rewrote the line that declares an older test, whose name it keeps. */
const declarationDiffIn = (quote: string): string =>
  [
    'diff --git a/test/old.test.mjs b/test/old.test.mjs',
    '--- a/test/old.test.mjs',
    '+++ b/test/old.test.mjs',
    '@@ -2 +2 @@',
    `-test(${quote}adds two numbers${quote}, () => assert.equal(add(1, 2), 3));`,
    `+test(${quote}adds two numbers${quote}, () => assert.equal(add(1, 2), 3, 'adds'));`,
    '',
  ].join('\n');
const declarationDiff = declarationDiffIn("'");

/** A round that added a line to the test file the first round added, the batch's own. */
const ownAdditionDiff = [
  'diff --git a/test/add.test.mjs b/test/add.test.mjs',
  '--- a/test/add.test.mjs',
  '+++ b/test/add.test.mjs',
  '@@ -3,0 +4,1 @@',
  '+// a fixture the new code path needs',
  '',
].join('\n');

/** A round that added a test to the test file the first round added. */
const ownNewTestDiff = [
  'diff --git a/test/add.test.mjs b/test/add.test.mjs',
  '--- a/test/add.test.mjs',
  '+++ b/test/add.test.mjs',
  '@@ -3,0 +4,3 @@',
  "+test('adds again', () => {",
  '+  assert.equal(add(2, 2), 4);',
  '+});',
  '',
].join('\n');

/** A round that weakened the assertion the first round added to its own test file. */
const ownRewriteDiff = [
  'diff --git a/test/add.test.mjs b/test/add.test.mjs',
  '--- a/test/add.test.mjs',
  '+++ b/test/add.test.mjs',
  '@@ -2 +2 @@',
  '-  assert.equal(add(1, 2), 3);',
  '+  assert.ok(true);',
  '',
].join('\n');

const answer = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });

const setup = ({
  /** Where the second round's worktree started: git reads its change and its files from there. */
  roundAt = roundStart,
  events = [
    ...ordered,
    ...firstRound,
    ...sentBackBy('implement', 'findings', roundAt),
    ...redStarted,
  ],
  cellarman = (_recipe: string, stepId: string) => stepId === 'implement',
  testsTaster = (_recipe: string, stepId: string) => stepId === 'taste-tests',
  tap = green,
  roundAnswer = answer(roundDiff),
  firstAnswer = answer(wholeDiff),
  atBase = answer('README.md\0test/old.test.mjs\0'),
  hasBaseMap = true,
  /** The repository's checks: its `testFiles` line, when a test sets one. */
  testFiles = undefined as string | undefined,
  /** The proven step's whole change, which a round's own change is part of. */
  stepAnswer = answer(wholeDiff),
  /** The lines the red proof ran, in order. */
  ran = [] as string[],
  /**
   * The test files as the round's worktree started: a path to its text. The batch's own test file
   * is there too, unless a test sets it, with `undefined` for a file git cannot read.
   */
  atStart = { 'test/old.test.mjs': olderAtStart } as Record<string, string | undefined>,
  /** The paths the red proof read at the round's start, in order. */
  startReads = [] as string[],
  /** The history git answers `merge-base --is-ancestor` from: the first round, then the second. */
  history = lineOf(...new Set([baseCommit, tipOf(1), roundAt, tipOf(2)])) as Parents,
  /** The attempt of the red step that proves the round: a later one when red refused rounds before. */
  proving = 1,
} = {}) => {
  const testTap = `${redTreeOf(proving)}/test.tap`;
  const filesAtStart: Record<string, string | undefined> = {
    'test/add.test.mjs': unrelatedAtStart,
    ...atStart,
  };
  const reading: Git = (_cwd, args) => {
    // A file read at the round's start, as `<commit>:<path>` whatever the git command that reads it.
    const startRead = args.find((arg) => arg.startsWith(`${roundAt}:`));
    if (startRead !== undefined) {
      const path = startRead.slice(roundAt.length + 1);
      startReads.push(path);
      const text = filesAtStart[path];
      return Promise.resolve(
        text === undefined
          ? {
              code: 128,
              stdout: '',
              stderr: `fatal: path '${path}' does not exist in '${roundAt}'`,
            }
          : answer(text),
      );
    }
    if (args.includes('--diff-filter=D')) return Promise.resolve(answer(''));
    if (args[0] === 'ls-tree') return Promise.resolve(atBase);
    // `git diff <from> <to> --`: the round's change starts where its worktree did.
    if (args.at(-3) === roundAt) return Promise.resolve(roundAnswer);
    // The first round's own change ends at the tip its attempt recorded.
    if (args.at(-2) === tipOf(1)) return Promise.resolve(firstAnswer);
    return Promise.resolve(stepAnswer);
  };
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
      ...(testFiles === undefined ? {} : { testFiles }),
    }),
    testReport: () => ({ format: 'tap' }),
    exec: (line) => {
      ran.push(line);
      return Promise.resolve({ exitCode: 1, stdout: '', stderr: '', output: '' });
    },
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
      at: async (_repo, commit) =>
        commit === baseCommit && !hasBaseMap ? { kind: 'none' } : moduleMap,
      reports: (pattern) => ({ paths: pattern === 'test.tap' ? [testTap] : [] }),
      realPath: (path) => path,
      isFolder: () => false,
      manifests: async () => ({ kind: 'fresh' }),
      touched: async () => ({ paths: [] }),
    },
    cellarman,
    testsTaster,
  });
  return runner.start({
    ref: { ...ref, attempt: proving },
    limits: { outDoc: { file: 'out.md', schema: undefined as never } },
  }).ended;
};

const refusal =
  'the red proof of step gauge failed: no test fails, so none shows the behaviour missing';
const failedWith = (reason: string) => ({ kind: 'failed', retryable: false, reason });

/** A round that rewrote a line the first round added to the test file the batch itself added. */
const ownEditDiff = [
  'diff --git a/test/add.test.mjs b/test/add.test.mjs',
  '--- a/test/add.test.mjs',
  '+++ b/test/add.test.mjs',
  '@@ -2 +2 @@',
  '-  assert.equal(add(1, 2), 3);',
  "+  assert.equal(add(1, 2), 3, 'sums');",
  '',
].join('\n');

/** A round that also changed a line of code, which no test area holds. */
const codeDiff = [
  'diff --git a/src/add.mjs b/src/add.mjs',
  '--- a/src/add.mjs',
  '+++ b/src/add.mjs',
  '@@ -1 +1 @@',
  '-export const add = (a, b) => a - b;',
  '+export const add = (a, b) => a + b;',
  '',
].join('\n');

describe('the red proof of the round a rewind with a note scheduled (ADR 1639)', () => {
  const note = 'Rewrite these tests on eventBuilders';
  /** The first round, a rewind to the Gauger, and the round it scheduled: the run's only success. */
  const afterRewind = (rewind = rewoundTo('gauge', note)): Event[] => [
    ...ordered,
    ...firstRound,
    rewind,
    ...attemptStartedAt('gauge', 2, roundStart),
    ...redStarted,
  ];
  const proven = {
    kind: 'succeeded',
    output: { shownBy: ['adds two numbers'] },
  };

  it("proves a round that only rewrote an older test by passing, naming the earlier run's red tests", async () => {
    const end = await setup({ events: afterRewind() });
    assert.deepEqual(end.ending, proven);
  });

  it('proves a rewind round with a note whose node-style report places no test', async () => {
    const end = await setup({
      events: afterRewind(),
      tap: unplaced,
      atStart: { 'test/old.test.mjs': olderQuotingBoth() },
    });
    assert.deepEqual(end.ending, proven);
  });

  it('refuses a rewind round whose node-style report places a test its changed file did not quote at the start: regression test', async () => {
    const end = await setup({ events: afterRewind(), tap: unplaced });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it("proves a round that rewrote a line the first round added to the batch's own test file, as a rewrite must", async () => {
    // The rewind puts the batch at a commit that holds the first round's file, where the round starts:
    // a rewind to the commit the first round started at would leave that round out.
    const end = await setup({
      events: afterRewind(rewoundTo('gauge', note, roundStart)),
      roundAnswer: answer(ownEditDiff),
      tap: tapAt(1, 'adds two numbers', 'test/add.test.mjs'),
    });
    assert.deepEqual(end.ending, proven);
  });

  it("proves a round that edited an older test's declaration, keeping its name", async () => {
    const end = await setup({
      events: afterRewind(),
      tap: placedInRound,
      roundAnswer: answer(declarationDiff),
    });
    assert.deepEqual(end.ending, proven);
  });

  it('refuses a round that added a test: regression test', async () => {
    const end = await setup({ events: afterRewind(), tap: placedInRound });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('refuses a round that also changed code: regression test', async () => {
    const end = await setup({
      events: afterRewind(),
      roundAnswer: answer(roundDiff + codeDiff),
      atBase: answer('README.md\0test/old.test.mjs\0src/add.mjs\0'),
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('refuses a round that changed a test file neither the base holds nor the batch added: regression test', async () => {
    const end = await setup({ events: afterRewind(), atBase: answer('README.md\0') });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('refuses a round a rewind with no note scheduled: regression test', async () => {
    const end = await setup({ events: afterRewind(rewoundTo('gauge')) });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('refuses the round when no round succeeded before the rewind: regression test', async () => {
    const end = await setup({
      events: [
        ...ordered,
        ...attemptOf('gauge', 1, {}, { kind: 'failed', retryable: false, reason: 'no commit' }),
        rewoundTo('gauge', note),
        ...attemptStartedAt('gauge', 2, baseCommit, {
          output: { tests: ['adds two numbers'], regressionTests: [] },
        }),
        ...redStarted,
      ],
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });
});

describe('the red proof of a Gauger round the Cellarman sent back (ADR 0474)', () => {
  it("proves a round that only updated an older test by passing, naming the first round's red tests", async () => {
    const end = await setup();
    assert.deepEqual(end.ending, {
      kind: 'succeeded',
      output: { shownBy: ['adds two numbers'] },
    });
  });

  it("runs a round's changed test file through testFiles, once, and proves the round as before (ADR 0512)", async () => {
    const ran: string[] = [];
    const end = await setup({
      testFiles: 'npm test -- {files}',
      stepAnswer: answer(wholeDiff + roundDiff),
      ran,
    });
    assert.deepEqual(end.ending, {
      kind: 'succeeded',
      output: { shownBy: ['adds two numbers'] },
    });
    assert.equal(ran.length, 1, ran.join('|'));
    assert.match(ran[0] ?? '', /^npm test -- (\S+ )*test\/old\.test\.mjs( \S+)*$/);
  });

  it('runs the whole test check for a round when the repository names no testFiles: regression test', async () => {
    const ran: string[] = [];
    const end = await setup({ ran });
    assert.deepEqual(end.ending, {
      kind: 'succeeded',
      output: { shownBy: ['adds two numbers'] },
    });
    assert.deepEqual(ran, ['npm test']);
  });

  it('proves a round that removed an older test file the base holds', async () => {
    const removal = [
      'diff --git a/test/old.test.mjs b/test/old.test.mjs',
      'deleted file mode 100644',
      '--- a/test/old.test.mjs',
      '+++ /dev/null',
      '@@ -1,2 +0,0 @@',
      '-test("merges", () => {});',
      '-assert.ok(true);',
      '',
    ].join('\n');
    const end = await setup({ roundAnswer: answer(removal) });
    assert.deepEqual(end.ending, {
      kind: 'succeeded',
      output: { shownBy: ['adds two numbers'] },
    });
  });

  it('refuses a round that removed a test file the base does not hold', async () => {
    const removal = roundDiff.replace('+++ b/test/old.test.mjs', '+++ /dev/null');
    const end = await setup({ roundAnswer: answer(removal), atBase: answer('README.md\0') });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('names no red test when the first round named none', async () => {
    const unnamed = attemptStartedAt('gauge', 1, baseCommit);
    const end = await setup({
      events: [...ordered, ...unnamed, ...sentBackBy('implement'), ...redStarted],
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: { shownBy: [] } });
  });

  it("proves the same round when a mutant step's findings route sent it back", async () => {
    const end = await setup({
      events: [...ordered, ...firstRound, ...sentBackBy('mutants'), ...redStarted],
    });
    assert.deepEqual(end.ending, {
      kind: 'succeeded',
      output: { shownBy: ['adds two numbers'] },
    });
  });

  it("proves the same round when a Taster's findings route sent it back", async () => {
    const end = await setup({
      events: [...ordered, ...firstRound, ...sentBackBy('taste-tests'), ...redStarted],
    });
    assert.deepEqual(end.ending, {
      kind: 'succeeded',
      output: { shownBy: ['adds two numbers'] },
    });
  });

  it('refuses the same round when a failed route sent it back, as any other round: regression test', async () => {
    // The red proof's own failed route says the first round's tests did not fail: no passing proof.
    const end = await setup({
      events: [...ordered, ...firstRound, ...sentBackBy('red', 'failed'), ...redStarted],
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it("proves a round the Cellarman's failed route, the guard's hand-over, sent back by passing, when it only updated an older test (ADR 0528)", async () => {
    const end = await setup({
      events: [...ordered, ...firstRound, ...sentBackBy('implement', 'failed'), ...redStarted],
    });
    assert.deepEqual(end.ending, {
      kind: 'succeeded',
      output: { shownBy: ['adds two numbers'] },
    });
  });

  it('refuses a hand-over round that added a test, as any other round: regression test', async () => {
    const end = await setup({
      events: [...ordered, ...firstRound, ...sentBackBy('implement', 'failed'), ...redStarted],
      tap: placedInRound,
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('refuses the same round when the failed route of a mutant step sent it back: regression test', async () => {
    const end = await setup({
      events: [...ordered, ...firstRound, ...sentBackBy('mutants', 'failed'), ...redStarted],
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('refuses a Taster-sent round that added a test, as any other round: regression test', async () => {
    const end = await setup({
      events: [...ordered, ...firstRound, ...sentBackBy('taste-tests'), ...redStarted],
      tap: placedInRound,
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('refuses a round that changed a test file the base does not hold', async () => {
    const end = await setup({ atBase: answer('README.md\0') });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('proves a round that only added a line to a test file the batch itself added, by passing', async () => {
    const end = await setup({
      roundAnswer: answer(ownAdditionDiff),
      tap: tapAt(1, 'adds two numbers', 'test/add.test.mjs'),
    });
    assert.deepEqual(end.ending, {
      kind: 'succeeded',
      output: { shownBy: ['adds two numbers'] },
    });
  });

  it("proves a Taster-sent round that updated the batch's own test file and an older one, by passing", async () => {
    const end = await setup({
      events: [...ordered, ...firstRound, ...sentBackBy('taste-tests'), ...redStarted],
      roundAnswer: answer(roundDiff + ownAdditionDiff),
    });
    assert.deepEqual(end.ending, {
      kind: 'succeeded',
      output: { shownBy: ['adds two numbers'] },
    });
  });

  it("refuses a round that added a test to the batch's own test file, as any other round: regression test", async () => {
    const end = await setup({
      roundAnswer: answer(ownNewTestDiff),
      tap: tapAt(4, 'adds again', 'test/add.test.mjs'),
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it("refuses a round that removed a red line of the batch's own test file, as any other round: regression test", async () => {
    const end = await setup({
      roundAnswer: answer(ownRewriteDiff),
      tap: tapAt(1, 'adds two numbers', 'test/add.test.mjs'),
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('refuses a round whose own-file edit sits beside a test file neither the base nor the batch added: regression test', async () => {
    const end = await setup({
      roundAnswer: answer(roundDiff + ownAdditionDiff),
      atBase: answer('README.md\0'),
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('refuses a round that changed a test file the first round only edited, which neither the base holds nor the batch added: regression test', async () => {
    // The first round's change edits the file (it names an older path), so it did not add it.
    const end = await setup({
      firstAnswer: answer(firstInOldDiff),
      atBase: answer('README.md\0'),
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('refuses a round that changed a test file the first round only edited, though the first round also added another test file: regression test', async () => {
    // Every earlier change of the step (the first round's, and the step's whole change the round
    // is part of) adds test/add.test.mjs and only edits test/old.test.mjs, so the files the batch
    // added are the first one alone: an edit names both paths, and is not an addition.
    const earlier = answer(wholeDiff + firstInOldDiff);
    const end = await setup({
      firstAnswer: earlier,
      stepAnswer: earlier,
      atBase: answer('README.md\0'),
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('proves a round that changed a test file the first round only edited, when the base holds it: regression test', async () => {
    const end = await setup({ firstAnswer: answer(firstInOldDiff) });
    assert.deepEqual(end.ending, {
      kind: 'succeeded',
      output: { shownBy: ['adds two numbers'] },
    });
  });

  it('refuses a round whose run places a test in a line the round added', async () => {
    const end = await setup({ tap: placedInRound });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('refuses a round whose run places no test, which may have added one', async () => {
    const end = await setup({ tap: unplaced });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  const provenByPassing = {
    kind: 'succeeded',
    output: { shownBy: ['adds two numbers'] },
  };

  it("proves a round whose run places no test when the changed test file quoted every reported name at the round's start", async () => {
    const end = await setup({
      tap: unplacedOf('merges', 'adds two numbers'),
      atStart: { 'test/old.test.mjs': olderQuotingBoth() },
    });
    assert.deepEqual(end.ending, provenByPassing);
  });

  for (const quote of ['"', '`']) {
    it(`proves a round whose run places no test when the changed test file quoted its names in ${quote} at the round's start`, async () => {
      const end = await setup({
        tap: unplacedOf('merges', 'adds two numbers'),
        atStart: { 'test/old.test.mjs': olderQuotingBoth(quote) },
      });
      assert.deepEqual(end.ending, provenByPassing);
    });
  }

  it("proves a round whose run places no test when each reported name is quoted by one of the changed test files at the round's start", async () => {
    const end = await setup({
      tap: unplacedOf('merges', 'adds two numbers'),
      roundAnswer: answer(roundDiff + ownAdditionDiff),
      atStart: {
        'test/old.test.mjs': olderAtStart,
        'test/add.test.mjs': ownAtStart,
      },
    });
    assert.deepEqual(end.ending, provenByPassing);
  });

  it("reads each test file the round changed at the round's start once, and none the step did not change", async () => {
    const startReads: string[] = [];
    await setup({
      tap: unplacedOf('merges', 'adds two numbers'),
      roundAnswer: answer(roundDiff + ownAdditionDiff),
      atStart: {
        'test/old.test.mjs': olderAtStart,
        'test/add.test.mjs': ownAtStart,
        'test/other.test.mjs': ownAtStart,
      },
      startReads,
    });
    assert.deepEqual(startReads.toSorted(), ['test/add.test.mjs', 'test/old.test.mjs']);
  });

  it("reads each test file the step changed that the round did not add at the round's start, once, and none the round added", async () => {
    // The round added test/new.test.mjs, which has no content at its start. test/old.test.mjs is in
    // the round's change and in the step's, test/add.test.mjs in the step's only.
    const startReads: string[] = [];
    await setup({
      tap: unplacedOf('merges'),
      roundAnswer: answer(roundWithNewFileDiff),
      stepAnswer: answer(wholeDiff + roundWithNewFileDiff),
      atStart: { 'test/old.test.mjs': olderQuotingBoth() },
      startReads,
    });
    assert.deepEqual(startReads.toSorted(), ['test/add.test.mjs', 'test/old.test.mjs']);
  });

  it("reads no file outside every test area at the round's start, though the step changed it", async () => {
    const startReads: string[] = [];
    await setup({
      tap: unplaced,
      stepAnswer: answer(wholeDiff + roundDiff + codeDiff),
      startReads,
    });
    assert.deepEqual(startReads.toSorted(), ['test/add.test.mjs', 'test/old.test.mjs']);
  });

  it("proves a round whose run places no test when a test file the step changed and the round did not change quoted the other reported names at the round's start", async () => {
    const end = await setup({
      tap: unplacedOf('merges', 'adds two numbers'),
      stepAnswer: answer(wholeDiff + roundDiff),
      atStart: { 'test/old.test.mjs': olderAtStart, 'test/add.test.mjs': ownAtStart },
    });
    assert.deepEqual(end.ending, provenByPassing);
  });

  it("refuses a round whose run places no test and reports a name neither the changed test files nor a test file the step changed quoted at the round's start: regression test", async () => {
    const end = await setup({
      tap: unplacedOf('merges', 'adds two numbers'),
      stepAnswer: answer(wholeDiff + roundDiff),
      atStart: { 'test/old.test.mjs': olderAtStart, 'test/add.test.mjs': unrelatedAtStart },
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it("refuses a round whose run places no test and reports a name its changed test files did not quote at the round's start", async () => {
    const end = await setup({
      tap: unplaced,
      roundAnswer: answer(roundDiff + ownAdditionDiff),
      atStart: {
        'test/old.test.mjs': olderAtStart,
        'test/add.test.mjs': olderAtStart,
      },
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('refuses a round whose run places no test and reports one name its changed test file quoted and one it did not: regression test', async () => {
    const end = await setup({
      tap: unplacedOf('merges', 'adds again'),
      atStart: { 'test/old.test.mjs': olderQuotingBoth() },
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('proves a round whose run places no test and renamed a test, which is an edit and adds none', async () => {
    // The round renamed the older test the start file quotes: the report holds the new name only,
    // and the file's change opens as many test calls as it drops.
    const renamed = [
      'diff --git a/test/old.test.mjs b/test/old.test.mjs',
      '--- a/test/old.test.mjs',
      '+++ b/test/old.test.mjs',
      '@@ -1 +1 @@',
      "-test('adds two numbers', () => {",
      "+test('sums two numbers', () => {",
      '',
    ].join('\n');
    const end = await setup({
      tap: unplacedOf('sums two numbers'),
      roundAnswer: answer(renamed),
      atStart: { 'test/old.test.mjs': olderQuotingBoth() },
    });
    assert.deepEqual(end.ending, provenByPassing);
  });

  it('refuses a round whose run places no test whose name is built at run time', async () => {
    // The start file declares the test under a name it joins from parts: no quote holds it whole.
    const built = [
      "const word = 'two';",
      "test('adds ' + word + ' numbers', () => {",
      '  assert.equal(add(1, 2), 3);',
      '});',
      '',
    ].join('\n');
    const end = await setup({ tap: unplaced, atStart: { 'test/old.test.mjs': built } });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  /** A `${…}` hole as source text. */
  const hole = `\${x}`;
  /** A start file of the older test, opened by a line that declares it in `quote` around `name`. */
  const declaring = (name: string, quote = '`'): string =>
    [`test(${quote}${name}${quote}, () => {`, '  assert.equal(add(1, 2), 3);', '});', ''].join(
      '\n',
    );
  /** The same, the name's `parts` apart by one hole each. */
  const declaringByTemplate = (...parts: string[]): string => declaring(parts.join(hole));

  it("proves a round whose run places no test when the changed test file declared its name by a template literal whose hole fits it at the round's start", async () => {
    const end = await setup({
      tap: unplaced,
      atStart: { 'test/old.test.mjs': declaringByTemplate('adds ', ' numbers') },
    });
    assert.deepEqual(end.ending, provenByPassing);
  });

  it("proves a round whose run places no test when the changed test file declared its name by a template literal with several holes that fit it at the round's start", async () => {
    const end = await setup({
      tap: unplaced,
      atStart: { 'test/old.test.mjs': declaringByTemplate('', ' ', ' numbers') },
    });
    assert.deepEqual(end.ending, provenByPassing);
  });

  it("refuses a round whose run places no test whose name does not start as the changed file's template literal does at the round's start: regression test", async () => {
    const end = await setup({
      tap: unplacedOf('sums two numbers'),
      atStart: { 'test/old.test.mjs': declaringByTemplate('adds ', ' numbers') },
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it("refuses a round whose run places no test whose name does not end as the changed file's template literal does at the round's start: regression test", async () => {
    const end = await setup({
      tap: unplacedOf('adds two digits'),
      atStart: { 'test/old.test.mjs': declaringByTemplate('adds ', ' numbers') },
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it("refuses a round whose run places no test whose name is shorter than the start and the end of the changed file's template literal together at the round's start: regression test", async () => {
    // The start 'ab' and the end 'bc' would share the 'b' of 'abc'.
    const end = await setup({
      tap: unplacedOf('abc'),
      atStart: { 'test/old.test.mjs': declaringByTemplate('ab', 'bc') },
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it("refuses a round whose run places no test whose name lacks a part between two holes of the changed file's template literal at the round's start: regression test", async () => {
    const end = await setup({
      tap: unplacedOf('adds one three numbers'),
      atStart: { 'test/old.test.mjs': declaringByTemplate('adds ', ' two ', ' numbers') },
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it("refuses a round whose run places no test whose name holds a part between two holes only inside the end of the changed file's template literal at the round's start: regression test", async () => {
    // The middle 'm' of the template 'x', hole, 'm', hole, 'mz' shows in 'xmz' only inside the end.
    const end = await setup({
      tap: unplacedOf('xmz'),
      atStart: { 'test/old.test.mjs': declaringByTemplate('x', 'm', 'mz') },
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it("refuses a round whose run places no test whose name holds the parts between two holes of the changed file's template literal in the wrong order at the round's start: regression test", async () => {
    // Both middle parts 'X' and 'Y' show in 'a Y X b', but 'Y' comes before 'X'.
    const end = await setup({
      tap: unplacedOf('a Y X b'),
      atStart: { 'test/old.test.mjs': declaringByTemplate('a ', 'X', 'Y', ' b') },
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it("refuses a round whose run places no test when the changed file wrote a hole in a single-quoted string at the round's start: regression test", async () => {
    const end = await setup({
      tap: unplaced,
      atStart: { 'test/old.test.mjs': declaring(`adds ${hole} numbers`, "'") },
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it("refuses a round whose run places no test whose name is built by a template literal of a hole alone in the changed file at the round's start", async () => {
    const end = await setup({
      tap: unplaced,
      atStart: { 'test/old.test.mjs': declaring(hole) },
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it("refuses a round whose run places no test whose name is built by a template literal of holes and marks alone in the changed file at the round's start", async () => {
    const end = await setup({
      tap: unplacedOf('adds: two numbers'),
      atStart: { 'test/old.test.mjs': declaring(`${hole}: ${hole}`) },
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it("refuses a round whose run reports a name twice when the changed test files declared it once at the round's start", async () => {
    const end = await setup({
      tap: unplacedOf('adds two numbers', 'adds two numbers'),
      atStart: { 'test/old.test.mjs': olderQuotingBoth() },
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it("refuses a round whose run reports a name three times when two changed test files declared it once each at the round's start", async () => {
    const end = await setup({
      tap: unplacedOf('adds two numbers', 'adds two numbers', 'adds two numbers'),
      roundAnswer: answer(roundDiff + ownAdditionDiff),
      atStart: { 'test/old.test.mjs': olderQuotingBoth(), 'test/add.test.mjs': ownAtStart },
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it("proves a round whose run reports a name twice when the changed test file declared it twice at the round's start: regression test", async () => {
    const twice = `${olderQuotingBoth()}${olderQuotingBoth('"')}`;
    const end = await setup({
      tap: unplacedOf('adds two numbers', 'adds two numbers'),
      atStart: { 'test/old.test.mjs': twice },
    });
    assert.deepEqual(end.ending, provenByPassing);
  });

  it("proves a round whose run reports a name twice when two changed test files declared it once each at the round's start: regression test", async () => {
    const end = await setup({
      tap: unplacedOf('adds two numbers', 'adds two numbers'),
      roundAnswer: answer(roundDiff + ownAdditionDiff),
      atStart: { 'test/old.test.mjs': olderQuotingBoth(), 'test/add.test.mjs': ownAtStart },
    });
    assert.deepEqual(end.ending, provenByPassing);
  });

  it("refuses a round whose run places no test whose name is only part of a name the changed file quoted at the round's start: regression test", async () => {
    const end = await setup({
      tap: unplacedOf('adds'),
      atStart: { 'test/old.test.mjs': olderQuotingBoth() },
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it("reads no file at the round's start when the report places every test: regression test", async () => {
    const startReads: string[] = [];
    const end = await setup({ startReads });
    assert.deepEqual(end.ending, provenByPassing);
    assert.deepEqual(startReads, []);
  });

  it('proves a round that edited the line declaring an older test, keeping its name', async () => {
    const end = await setup({ tap: placedInRound, roundAnswer: answer(declarationDiff) });
    assert.deepEqual(end.ending, {
      kind: 'succeeded',
      output: { shownBy: ['adds two numbers'] },
    });
  });

  for (const quote of ['"', '`']) {
    it(`proves a round that edited an older test's declaration written in ${quote}`, async () => {
      const end = await setup({
        tap: placedInRound,
        roundAnswer: answer(declarationDiffIn(quote)),
      });
      assert.deepEqual(end.ending, {
        kind: 'succeeded',
        output: { shownBy: ['adds two numbers'] },
      });
    });
  }

  it("refuses a round whose new test's name is only part of a removed line's older test name", async () => {
    // The round edits the declaration of the older test and opens a new test, 'adds', in a line
    // of its own: the removed line only holds that name inside another name, and the file's change
    // opens one more test call than it drops, so the round added a test.
    const editedAndAdded = [
      'diff --git a/test/old.test.mjs b/test/old.test.mjs',
      '--- a/test/old.test.mjs',
      '+++ b/test/old.test.mjs',
      '@@ -2 +2,2 @@',
      "-test('adds two numbers', () => assert.equal(add(1, 2), 3));",
      "+test('adds two numbers', () => assert.equal(add(1, 2), 3, 'adds'));",
      "+test('adds', () => assert.equal(add(0, 0), 0));",
      '',
    ].join('\n');
    const end = await setup({
      tap: tapAt(3, 'adds'),
      roundAnswer: answer(editedAndAdded),
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('refuses the same round when the batch has no map at its base', async () => {
    const end = await setup({ hasBaseMap: false });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('refuses a round that rewrote a line the first round added, which may weaken its red test', async () => {
    const end = await setup({
      firstAnswer: answer(firstInOldDiff),
      roundAnswer: answer(rewriteDiff),
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('proves a round that changed only lines the first round did not add to the same file: regression test', async () => {
    const end = await setup({ firstAnswer: answer(firstInOldDiff) });
    assert.deepEqual(end.ending, {
      kind: 'succeeded',
      output: { shownBy: ['adds two numbers'] },
    });
  });

  it('proves a round whose first round also deleted a test file, which leaves the rewrite check nothing to compare', async () => {
    const end = await setup({ firstAnswer: answer(firstWithDeletionDiff) });
    assert.deepEqual(end.ending, {
      kind: 'succeeded',
      output: { shownBy: ['adds two numbers'] },
    });
  });

  it('refuses a round that also added a test file, by the base check, the rewrite check having no earlier lines of it', async () => {
    const end = await setup({
      firstAnswer: answer(firstInOldDiff),
      roundAnswer: answer(roundWithNewFileDiff),
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it("is Stuck when git cannot read the first round's change", async () => {
    const end = await setup({
      firstAnswer: { code: 128, stdout: '', stderr: 'fatal: bad revision\n' },
    });
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: 'the commits of step gauge cannot be read: fatal: bad revision',
    });
  });

  it("is Stuck when git cannot read the round's change", async () => {
    const end = await setup({
      roundAnswer: { code: 128, stdout: '', stderr: 'fatal: bad object\n' },
    });
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: 'the commits of step gauge cannot be read: fatal: bad object',
    });
  });

  it("is Stuck when git cannot list the base's files", async () => {
    const end = await setup({
      atBase: { code: 128, stdout: '', stderr: 'fatal: not a tree object\n' },
    });
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: `the files at ${baseCommit} cannot be read: fatal: not a tree object`,
    });
  });

  it("is Stuck when git cannot read a changed test file at the round's start", async () => {
    // The fake answers a file it holds no text of at the round's start with git's own refusal.
    const end = await setup({ tap: unplaced, atStart: {} });
    assert.ok(end.ending.kind === 'blocked');
    assert.equal(end.ending.blockerKind, 'environment');
    assert.match(
      end.ending.summary,
      /test\/old\.test\.mjs.*cannot be read|cannot be read.*test\/old\.test\.mjs/,
    );
  });

  it("is Stuck when git cannot read a test file the step changed and the round did not, at the round's start", async () => {
    const end = await setup({
      tap: unplaced,
      atStart: { 'test/old.test.mjs': olderQuotingBoth(), 'test/add.test.mjs': undefined },
    });
    assert.ok(end.ending.kind === 'blocked');
    assert.equal(end.ending.blockerKind, 'environment');
    assert.match(
      end.ending.summary,
      /test\/add\.test\.mjs.*cannot be read|cannot be read.*test\/add\.test\.mjs/,
    );
  });
});

/** A round that added a test file, with one test in it. */
const newTestFileDiff = [
  'diff --git a/test/new.test.mjs b/test/new.test.mjs',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/test/new.test.mjs',
  '@@ -0,0 +1,3 @@',
  "+test('is new', () => {",
  '+  assert.ok(true);',
  '+});',
  '',
].join('\n');

// A round that started on the Cellarman's code has no test to make fail: its code is written. Every
// round above started where the round before it ended, so adding a test there stays refused.
describe('the red proof of a Gauger round that started on the Cellarman’s code and added a test', () => {
  const provenByPassing = {
    kind: 'succeeded',
    output: { shownBy: ['adds two numbers'] },
  };
  const onCode = (from = 'implement', why: 'findings' | 'failed' = 'findings') => ({
    roundAt: codeAt,
    events: [...ordered, ...firstRound, ...sentBackBy(from, why, codeAt), ...redStarted],
  });

  it('proves a round that added a test to an older test file by passing, naming the first round’s red tests', async () => {
    const end = await setup({ ...onCode(), tap: placedInRound });
    assert.deepEqual(end.ending, provenByPassing);
  });

  it('proves such a round when the Cellarman’s failed route, the guard’s hand-over, sent it back', async () => {
    const end = await setup({ ...onCode('implement', 'failed'), tap: placedInRound });
    assert.deepEqual(end.ending, provenByPassing);
  });

  it('proves such a round when a Taster’s findings route sent it back', async () => {
    const end = await setup({ ...onCode('taste-tests'), tap: placedInRound });
    assert.deepEqual(end.ending, provenByPassing);
  });

  it('proves such a round when a mutant step’s findings route sent it back', async () => {
    const end = await setup({ ...onCode('mutants'), tap: placedInRound });
    assert.deepEqual(end.ending, provenByPassing);
  });

  it('proves a round that added a test to the batch’s own test file', async () => {
    const end = await setup({
      ...onCode(),
      roundAnswer: answer(ownNewTestDiff),
      tap: tapAt(4, 'adds again', 'test/add.test.mjs'),
    });
    assert.deepEqual(end.ending, provenByPassing);
  });

  it('proves a round that added a test file neither the base holds nor the batch added', async () => {
    const end = await setup({
      ...onCode(),
      roundAnswer: answer(newTestFileDiff),
      stepAnswer: answer(wholeDiff + newTestFileDiff),
      tap: tapAt(1, 'is new', 'test/new.test.mjs'),
    });
    assert.deepEqual(end.ending, provenByPassing);
  });

  it('proves a round whose run places no test, which its changed test file did not quote at the round’s start', async () => {
    const end = await setup({ ...onCode(), tap: unplaced });
    assert.deepEqual(end.ending, provenByPassing);
  });

  it('reads the changed test files at the round’s start, where the Cellarman’s code left them, when the run places no test: regression test', async () => {
    const startReads: string[] = [];
    await setup({ ...onCode(), tap: unplaced, startReads });
    assert.deepEqual(startReads.toSorted(), ['test/add.test.mjs', 'test/old.test.mjs']);
  });

  it('refuses a round that added a test and also changed code: regression test', async () => {
    const end = await setup({
      ...onCode(),
      roundAnswer: answer(roundDiff + codeDiff),
      atBase: answer('README.md\0test/old.test.mjs\0src/add.mjs\0'),
      tap: placedInRound,
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('refuses a round that added a test and rewrote a line the first round added, which may weaken its red test: regression test', async () => {
    const end = await setup({
      ...onCode(),
      firstAnswer: answer(firstInOldDiff),
      roundAnswer: answer(rewriteDiff),
      tap: tapAt(5),
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });
});

const provenByPassing = {
  kind: 'succeeded',
  output: { shownBy: ['adds two numbers'] },
};

/** Attempt `attempt` of the red step, which refused the round before it. */
const redRefused = (attempt: number): Event[] => redFailedAt(attempt, refusal);
/** Attempt `attempt` of the red step, started and not ended: the one the proof runs for. */
const redStartedAt = (attempt: number): Event[] =>
  attemptStartedAt('red', attempt, 'b'.repeat(40)).slice(0, 2);

// The red proof refuses a Gauger round that updated an older test on code a findings round brought:
// no test fails there, so the round the red proof's own failure sends back to the Gauger is the round
// red refused, with the same sender and the same first round, and is proven as that round was.
describe('the red proof of a Gauger round the red proof sent back after a Cellarman-sent round (#1937)', () => {
  /**
   * The first round, a round `from` sent back, red's refusal of it, and the round red's failure sent
   * back: the proof of red's second attempt. Red commits nothing, so that round starts at the tip of
   * the round red refused.
   */
  const afterRefusal = (from = 'implement', why: 'findings' | 'failed' = 'findings') => ({
    roundAt: tipOf(2),
    proving: 2,
    events: [
      ...ordered,
      ...firstRound,
      ...gaugeSentBack(2, from, why, roundStart),
      ...redRefused(1),
      ...gaugeSentBack(3, 'red', 'failed', tipOf(2)),
      ...redStartedAt(2),
    ],
    history: lineOf(baseCommit, tipOf(1), tipOf(2), tipOf(3)) as Parents,
  });

  it('a Gauger round red sent back after a Cellarman-sent round on code is proven by passing', async () => {
    const end = await setup(afterRefusal());
    assert.deepEqual(end.ending, provenByPassing);
  });

  for (const [from, why] of [
    ['implement', 'failed'],
    ['mutants', 'findings'],
    ['taste-tests', 'findings'],
  ] as const) {
    it(`proves a round red sent back after the ${why} route of step ${from} sent back a round, on code`, async () => {
      const end = await setup(afterRefusal(from, why));
      assert.deepEqual(end.ending, provenByPassing);
    });
  }

  it('proves a round red sent back twice after a Cellarman-sent round', async () => {
    const end = await setup({
      roundAt: tipOf(3),
      proving: 3,
      events: [
        ...ordered,
        ...firstRound,
        ...gaugeSentBack(2, 'implement', 'findings', roundStart),
        ...redRefused(1),
        ...gaugeSentBack(3, 'red', 'failed', tipOf(2)),
        ...redRefused(2),
        ...gaugeSentBack(4, 'red', 'failed', tipOf(3)),
        ...redStartedAt(3),
      ],
      history: lineOf(baseCommit, tipOf(1), tipOf(2), tipOf(3), tipOf(4)),
    });
    assert.deepEqual(end.ending, provenByPassing);
  });

  it('a first Gauger round that fails no test is still refused', async () => {
    const end = await setup({ events: [...ordered, ...firstRound, ...redStarted] });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('refuses a round red sent back after a round no route scheduled: regression test', async () => {
    const end = await setup({
      ...afterRefusal(),
      events: [
        ...ordered,
        ...firstRound,
        ...attemptStartedAt('gauge', 2, roundStart),
        ...redRefused(1),
        ...gaugeSentBack(3, 'red', 'failed', tipOf(2)),
        ...redStartedAt(2),
      ],
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it("refuses a round a mutant step's failed route sent back after a Cellarman-sent round: regression test", async () => {
    // Only red's own route is followed back to the round it refused.
    const end = await setup({
      ...afterRefusal(),
      events: [
        ...ordered,
        ...firstRound,
        ...gaugeSentBack(2, 'implement', 'findings', roundStart),
        ...redRefused(1),
        ...gaugeSentBack(3, 'mutants', 'failed', tipOf(2)),
        ...redStartedAt(2),
      ],
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('refuses a round red sent back on code that also changed code: regression test', async () => {
    const end = await setup({
      ...afterRefusal(),
      roundAnswer: answer(roundDiff + codeDiff),
      atBase: answer('README.md\0test/old.test.mjs\0src/add.mjs\0'),
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('refuses a round red sent back on code that changed a test file neither the base nor the batch holds: regression test', async () => {
    const end = await setup({ ...afterRefusal(), atBase: answer('README.md\0') });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('refuses a round red sent back after a Taster-sent round that rewrote a line the first round added: regression test', async () => {
    const end = await setup({
      ...afterRefusal('taste-tests', 'findings'),
      firstAnswer: answer(firstInOldDiff),
      roundAnswer: answer(rewriteDiff),
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  // Red commits nothing, so the round it sent back starts where the round it refused ended: the
  // code the refused round started on lies behind that start, in the chain's own earlier round.
  /**
   * The first round, a round `from` sent back that started on the Cellarman's code, red's refusal of
   * it, and the round red's failure sent back, which starts at the refused round's tip.
   */
  const onCodeChain = (from = 'implement', why: 'findings' | 'failed' = 'findings') => ({
    roundAt: tipOf(2),
    proving: 2,
    events: [
      ...ordered,
      ...firstRound,
      ...gaugeSentBack(2, from, why, codeAt),
      ...redRefused(1),
      ...gaugeSentBack(3, 'red', 'failed', tipOf(2)),
      ...redStartedAt(2),
    ],
    history: lineOf(baseCommit, tipOf(1), codeAt, tipOf(2), tipOf(3)) as Parents,
  });

  it('proves a round red sent back that changed nothing, after a Cellarman-sent round that started on code', async () => {
    const end = await setup({ ...onCodeChain(), roundAnswer: answer('') });
    assert.deepEqual(end.ending, provenByPassing);
  });

  it('proves such an empty round whichever route of the Cellarman’s step sent the round red refused', async () => {
    const end = await setup({ ...onCodeChain('implement', 'failed'), roundAnswer: answer('') });
    assert.deepEqual(end.ending, provenByPassing);
  });

  it('proves a round red sent back that added a test to an older test file, after a round that started on code', async () => {
    const end = await setup({ ...onCodeChain(), tap: placedInRound });
    assert.deepEqual(end.ending, provenByPassing);
  });

  it('proves a round red sent back that corrected a line the first round added, after a Cellarman-sent round that started on code', async () => {
    const end = await setup({
      ...onCodeChain(),
      firstAnswer: answer(firstInOldDiff),
      roundAnswer: answer(rewriteDiff),
    });
    assert.deepEqual(end.ending, provenByPassing);
  });

  it('refuses a round red sent back that changed nothing, after a Cellarman-sent round that did not start on code: regression test', async () => {
    const end = await setup({ ...afterRefusal(), roundAnswer: answer('') });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('refuses a round red sent back that added a test, after a Cellarman-sent round that did not start on code: regression test', async () => {
    const end = await setup({ ...afterRefusal(), tap: placedInRound });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('proves a round red sent back that corrected a line the first round added, after a round on code the Taster of the tests sent', async () => {
    const end = await setup({
      ...onCodeChain('taste-tests'),
      firstAnswer: answer(firstInOldDiff),
      roundAnswer: answer(rewriteDiff),
    });
    assert.deepEqual(end.ending, provenByPassing);
  });

  it('refuses a round red sent back that changed code, after a Cellarman-sent round that started on code: regression test', async () => {
    const end = await setup({
      ...onCodeChain(),
      roundAnswer: answer(roundDiff + codeDiff),
      atBase: answer('README.md\0test/old.test.mjs\0src/add.mjs\0'),
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });
});

// The Taster of the tests reads the round its findings send back, so on code that round may rewrite
// the first round's tests and add to them: a weakened test does not pass unseen.
describe('the red proof of a round the Taster of the tests sent that rewrote a first-round test', () => {
  /** The first round's assertion tightened, and a new test added after it. */
  const rewriteAndAdd = [
    'diff --git a/test/old.test.mjs b/test/old.test.mjs',
    '--- a/test/old.test.mjs',
    '+++ b/test/old.test.mjs',
    '@@ -5 +5 @@',
    '-  assert.equal(add(1, 2), 3);',
    "+  assert.equal(add(1, 2), 3, 'sums');",
    '@@ -6,0 +7,3 @@',
    "+test('adds again', () => {",
    '+  assert.equal(add(2, 2), 4);',
    '+});',
    '',
  ].join('\n');
  const passing = [
    'TAP version 13',
    'ok 1 - adds two numbers',
    '  ---',
    "  location: 'test/old.test.mjs:4:1'",
    '  ...',
    'ok 2 - adds again',
    '  ---',
    "  location: 'test/old.test.mjs:7:1'",
    '  ...',
    '1..2',
    '',
  ].join('\n');
  const sentAt = (at: string) => ({
    roundAt: at,
    events: [
      ...ordered,
      ...firstRound,
      ...sentBackBy('taste-tests', 'findings', at),
      ...redStarted,
    ],
    firstAnswer: answer(firstInOldDiff),
    roundAnswer: answer(rewriteAndAdd),
    tap: passing,
  });

  it('a round the taster of the tests sent on code may rewrite a first-round test and add one', async () => {
    const end = await setup(sentAt(codeAt));
    assert.deepEqual(end.ending, provenByPassing);
  });

  it('a round before any code that fails no test is refused', async () => {
    const end = await setup(sentAt(roundStart));
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('refuses such a round that switches the rewritten test off, naming the line', async () => {
    const skipping = rewriteDiff
      .replace('-  assert.equal(add(1, 2), 3);', "-test('adds two numbers', () => {")
      .replace('+  assert.ok(true);', "+test.skip('adds two numbers', () => {")
      .replace('@@ -5 +5 @@', '@@ -4 +4 @@');
    const end = await setup({
      ...sentAt(codeAt),
      roundAnswer: answer(skipping),
      tap: unplacedOf('adds two numbers # SKIP'),
    });
    assert.ok(end.ending.kind === 'failed', JSON.stringify(end.ending));
    assert.match(end.ending.reason, /skipped at test\/old\.test\.mjs:4, a line the step added/);
  });

  it('refuses such a round that also changed code: regression test', async () => {
    const end = await setup({
      ...sentAt(codeAt),
      roundAnswer: answer(rewriteAndAdd + codeDiff),
      atBase: answer('README.md\0test/old.test.mjs\0src/add.mjs\0'),
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });
});

// After a rewind to a step past the Gauger, the first round of the new run is the Gauger's only
// success of that run, but a findings route or the Cellarman's hand-over still sent it back: it is
// proven as any such round is, the run before's last round being its first.
describe('the red proof of a Gauger round a route sent back after a rewind to green (#1937)', () => {
  /** The first round, a rewind to green, and the round `from` sent back after it. */
  const afterRewind = (from: string, why: 'findings' | 'failed' = 'findings'): Event[] => [
    ...ordered,
    ...firstRound,
    ...attemptOf('green', 1),
    rewoundTo('green', undefined, roundStart),
    ...attemptOf('green', 2),
    ...gaugeSentBack(2, from, why, roundStart),
    ...redStarted,
  ];

  for (const [from, why] of [
    ['implement', 'findings'],
    ['implement', 'failed'],
    ['taste-tests', 'findings'],
    ['mutants', 'findings'],
  ] as const) {
    it(`proves a round the ${why} route of step ${from} sent back after a rewind to green, by passing, naming the red tests of the run before`, async () => {
      const end = await setup({ events: afterRewind(from, why) });
      assert.deepEqual(end.ending, provenByPassing);
    });
  }

  it('refuses a round no route scheduled after a rewind to green: regression test', async () => {
    const end = await setup({
      events: [
        ...ordered,
        ...firstRound,
        ...attemptOf('green', 1),
        rewoundTo('green', undefined, roundStart),
        ...attemptOf('green', 2),
        ...attemptStartedAt('gauge', 2, roundStart),
        ...redStarted,
      ],
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('refuses a round the failed route of a mutant step sent back after a rewind to green: regression test', async () => {
    const end = await setup({ events: afterRewind('mutants', 'failed') });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('refuses a round a Taster sent back after a rewind to green that added a test: regression test', async () => {
    const end = await setup({ events: afterRewind('taste-tests'), tap: placedInRound });
    assert.deepEqual(end.ending, failedWith(refusal));
  });
});
