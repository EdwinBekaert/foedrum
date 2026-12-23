// The red proof of a Gauger round a mutant step's findings route sent back: a round that
// adds a test is proven by a new test failing on a mutant the step left alive, since each new test
// passes on the round's code; through the check runner, on an injected process runner, git and
// scratch tree.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { OutDocRead } from '../../src/brewers/claude-runner.ts';
import { createCheckRunner } from '../../src/checks/check-runner.ts';
import { refusedForNoKill } from '../../src/checks/red-proof.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import type { AttemptEnd } from '../../src/engine/brewer-runner.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type Context, decide } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { mutantsCapEffects } from '../../src/engine/mutants-cap.ts';
import { loadRecipes, type StepChecks } from '../../src/engine/recipe-files.ts';
import type { Event, MutantRecord, ScheduleRoute } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import type { CommitTree } from '../../src/workspace/merge-tree-git.ts';
import { gitOnHistory, lineOf } from '../helpers/commit-history.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { attemptStartedAt, gaugeSentBack, redFailedAt, tipOf } from '../helpers/gauge-attempts.ts';
import { mutantsHost } from '../helpers/mutants-host.ts';
import { attemptOf, rewoundTo } from '../helpers/rewind-events.ts';

/** The folder of attempt `attempt` of the red step, where its run writes the test report. */
const redTreeOf = (attempt: number): string => `/work/acme.api/attempts/12-1/red/${attempt}`;
const baseCommit = 'a'.repeat(40);
/** Where the Brett step tested, and where the round started: the first round's tip. */
const roundStart = tipOf(1);
const roundTip = tipOf(2);
const deadlineAt = '2026-10-18T12:30:00.000Z';
const ref = { batchId: '12-1', stepId: 'red', attempt: 1 };

const code = [
  'export const add = (a, b) => a + b;',
  'export const clamp = (n) => (n > 10 ? 10 : n);',
  '',
].join('\n');

const survivedAdd: MutantRecord = {
  file: 'src/add.mjs',
  line: 1,
  description: 'add subtracts',
  original: 'export const add = (a, b) => a + b;',
  replacement: 'export const add = (a, b) => a - b;',
  verdict: { kind: 'survived' },
  durationMs: 0,
};
const survivedClamp: MutantRecord = {
  file: 'src/add.mjs',
  line: 2,
  description: 'clamp keeps the larger',
  original: 'export const clamp = (n) => (n > 10 ? 10 : n);',
  replacement: 'export const clamp = (n) => (n > 10 ? n : 10);',
  verdict: { kind: 'survived' },
  durationMs: 0,
};
const killedMultiply: MutantRecord = {
  file: 'src/add.mjs',
  line: 1,
  description: 'add multiplies',
  original: 'export const add = (a, b) => a + b;',
  replacement: 'export const add = (a, b) => a * b;',
  verdict: { kind: 'killed', by: 'adds two numbers' },
  durationMs: 0,
};
const survivedMultiply: MutantRecord = {
  ...killedMultiply,
  verdict: { kind: 'survived' },
};
/** A survivor recorded with the line it replaced but not the line it became. */
const survivedWithoutReplacement: MutantRecord = {
  file: 'src/add.mjs',
  line: 1,
  description: 'add subtracts',
  original: 'export const add = (a, b) => a + b;',
  verdict: { kind: 'survived' },
  durationMs: 0,
};
/** A survivor recorded with the line it became but not the line it replaced. */
const survivedWithoutOriginal: MutantRecord = {
  file: 'src/add.mjs',
  line: 1,
  description: 'add subtracts',
  replacement: 'export const add = (a, b) => a - b;',
  verdict: { kind: 'survived' },
  durationMs: 0,
};
/** A survivor an older event recorded, which carries no edit. */
const survivedWithoutEdit: MutantRecord = {
  file: 'src/add.mjs',
  line: 1,
  description: 'add subtracts',
  verdict: { kind: 'survived' },
  durationMs: 0,
};

const ordered: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', reason: 'l' }),
];
const firstRound = attemptStartedAt('gauge', 1, baseCommit, {
  output: { tests: ['adds two numbers'], regressionTests: [] },
});
/** The red step, started at the tip of the round it proves. */
const redStarted = attemptStartedAt('red', 1, roundTip).slice(0, 2);

/** The Brett step's attempt that tested the first round's tip and left `mutants`. */
const brettFound = (mutants: readonly MutantRecord[]): Event[] => {
  const brett = { batchId: '12-1', stepId: 'mutants', attempt: 1 };
  return [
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
      outcome: {
        kind: 'failed',
        retryable: false,
        reason: 'blocked (findings): the tests let a mutant survive',
      },
      mutants: [...mutants],
    }),
  ];
};

/**
 * A person's rewind to the green step, which ran once before it: the batch runs again from the
 * code the first round's tip holds.
 */
const rewoundToGreen: Event[] = [
  ...attemptOf('green', 1),
  rewoundTo('green', undefined, roundStart),
  ...attemptOf('green', 2),
];

/**
 * The first round, Brett's attempt and the second round, scheduled under `route`; a rewind to green
 * lies between the first round and Brett's attempt when `rewound` is set.
 */
const eventsOf = (
  mutants: readonly MutantRecord[],
  route: ScheduleRoute,
  rewound = false,
  refused = false,
  output: RoundOutput = null,
  first: readonly Event[] = firstRound,
): Event[] => [
  ...ordered,
  ...first,
  ...(rewound ? rewoundToGreen : []),
  ...brettFound(mutants),
  ...attemptStartedAt('gauge', 2, roundStart, { route, output }),
  // Red refused the second round, which commits nothing more: its failure sent a third round back,
  // from the second round's tip, and the red step's second attempt proves that one.
  ...(refused
    ? [
        ...redFailedAt(1, refusal),
        ...attemptStartedAt('gauge', 3, roundTip, {
          route: { from: 'red', why: 'failed' },
          output,
        }),
        ...attemptStartedAt('red', 2, tipOf(3)).slice(0, 2),
      ]
    : redStarted),
];

const fromBrett: ScheduleRoute = { from: 'mutants', why: 'findings' };

/** What a round's out doc holds, as the event log keeps it. */
type RoundOutput = Extract<StepOutcome, { kind: 'succeeded' }>['output'];

/** The second round: tests it adds to the older test file, three lines each, from line 4. */
const addedTests = (...names: string[]): string =>
  [
    'diff --git a/test/old.test.mjs b/test/old.test.mjs',
    '--- a/test/old.test.mjs',
    '+++ b/test/old.test.mjs',
    `@@ -3,0 +4,${3 * names.length} @@`,
    ...names.flatMap((name) => [`+test('${name}', () => {`, '+  assert.ok(true);', '+});']),
    '',
  ].join('\n');

/** A round that only reworded an assertion of an older test. */
const rewordedOlder = [
  'diff --git a/test/old.test.mjs b/test/old.test.mjs',
  '--- a/test/old.test.mjs',
  '+++ b/test/old.test.mjs',
  '@@ -2 +2 @@',
  '-  assert.equal(merge(1), 1);',
  "+  assert.equal(merge(1), 1, 'merges');",
  '',
].join('\n');

/** A round that tightened an assertion the first round added, in the file the first round added. */
const rewordedFirstRound = [
  'diff --git a/test/add.test.mjs b/test/add.test.mjs',
  '--- a/test/add.test.mjs',
  '+++ b/test/add.test.mjs',
  '@@ -2 +2 @@',
  '-  assert.equal(add(1, 2), 3);',
  "+  assert.equal(add(1, 2), 3, 'sums');",
  '',
].join('\n');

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

/** The older test file at the round's start: it declares the one test the run reports of it. */
const olderAtStart = [
  "test('merges', () => {",
  '  assert.equal(merge(1), 1);',
  '});',
  "test('adds two numbers', () => {",
  '  assert.equal(add(1, 2), 3);',
  '});',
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

/**
 * A run of the older test and the `added` ones, as node writes it: a passing test has no place, a
 * failing one its place in the older test file, where the round added its tests from line 4.
 */
const tapOf = (added: readonly string[], failing: readonly string[]): string => {
  const names = ['adds two numbers', ...added];
  const placeOf = (name: string): number =>
    name === 'adds two numbers' ? 1 : 4 + 3 * added.indexOf(name);
  return [
    'TAP version 13',
    ...names.flatMap((name, at) =>
      failing.includes(name)
        ? [
            `not ok ${at + 1} - ${name}`,
            '  ---',
            `  location: 'test/old.test.mjs:${placeOf(name)}:1'`,
            "  code: 'ERR_ASSERTION'",
            "  error: 'expected the sum'",
            '  ...',
          ]
        : [`ok ${at + 1} - ${name}`],
    ),
    `1..${names.length}`,
    '',
  ].join('\n');
};

const answer = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });

/** What a scratch tree was opened for: the commit, the file its edit rewrote and the file's text. */
interface Opened {
  commit: string;
  file: string | undefined;
  content: string;
}

const setup = ({
  mutants = [survivedAdd],
  route = fromBrett as ScheduleRoute,
  added = ['adds negatives'],
  roundDiff = addedTests(...added),
  /** The new tests that fail on the round's own code. */
  failsOnCode = [] as string[],
  /** The new tests that fail in a tree where the mutated file reads `content`. */
  failsOn = (content: string): string[] => (content.includes('a - b') ? ['adds negatives'] : []),
  tree = undefined as ((repo: string) => CommitTree) | undefined,
  opened = [] as Opened[],
  /** Whether the first round's test file declares its test at the round's start, as it does. */
  declaresFirstTest = false,
  /** A text of the mutated file for which the scratch tree cannot be made. */
  unmakable = undefined as string | undefined,
  /** Whether the attempt is stopped when a tree holding a survivor's edit is opened. */
  stopOnEdit = false,
  /** Whether a rewind to green lies between the first round and the mutant step's attempt. */
  rewound = false,
  /** Whether red refused the second round and its failure sent a third back, which red proves. */
  refused = false,
  /** The out doc the proven round wrote: a round that answered its findings has dispositions. */
  output = null as RoundOutput,
  /** The tests the first round named. */
  firstTests = ['adds two numbers'],
  /** The first round's own change. */
  firstDiff = wholeDiff,
  /** Test files as git reads them where the round started, in place of the ones above. */
  startTexts = {} as Record<string, string>,
  /** Test files as git reads them at the round's tip. */
  tipTexts = {} as Record<string, string>,
  /** The report of a run of a tree whose mutated file reads `content`, in place of `tapOf`. */
  reportOf = undefined as ((content: string) => string) | undefined,
} = {}): Promise<AttemptEnd> => {
  // The round the red step proves starts where the round before it ended, and red's tree is its own.
  const start = refused ? roundTip : roundStart;
  const proving = refused ? 2 : 1;
  const redTree = redTreeOf(proving);
  const textAt = (args: readonly string[], commit: string, texts: Record<string, string>) =>
    Object.entries(texts).find(([path]) => args.includes(`${commit}:${path}`))?.[1];
  const reading: Git = (_cwd, args) => {
    const given = textAt(args, start, startTexts) ?? textAt(args, tipOf(proving + 1), tipTexts);
    if (given !== undefined) return Promise.resolve(answer(given));
    if (declaresFirstTest && args.includes(`${roundStart}:test/add.test.mjs`)) {
      return Promise.resolve(answer("test('adds two numbers', () => {});\n"));
    }
    if (args[0] === 'cat-file' && args.some((arg) => arg.endsWith(':src/add.mjs'))) {
      return Promise.resolve(answer(code));
    }
    const startRead = args.find((arg) => arg.startsWith(`${start}:`));
    if (startRead !== undefined) {
      const path = startRead.slice(start.length + 1);
      return Promise.resolve(
        path === 'test/old.test.mjs'
          ? answer(olderAtStart)
          : path === 'test/add.test.mjs'
            ? answer("test('subtracts', () => {});\n")
            : { code: 128, stdout: '', stderr: `fatal: path '${path}' does not exist` },
      );
    }
    if (args.includes('--diff-filter=D')) return Promise.resolve(answer(''));
    if (args[0] === 'ls-tree') return Promise.resolve(answer('README.md\0test/old.test.mjs\0'));
    if (args.at(-3) === start) return Promise.resolve(answer(roundDiff));
    if (args.at(-2) === tipOf(1)) return Promise.resolve(answer(firstDiff));
    return Promise.resolve(answer(firstDiff + roundDiff));
  };
  const { git } = gitOnHistory(lineOf(baseCommit, tipOf(1), roundTip, tipOf(3)), reading);
  const checks: StepChecks = {
    find: (recipe, stepId) => (recipe === 'nip' && stepId === 'red' ? ['test'] : undefined),
    any: () => true,
    proves: (recipe, stepId) => (recipe === 'nip' && stepId === 'red' ? 'gauge' : undefined),
    redProof: (recipe) => (recipe === 'nip' ? { id: 'red', of: 'gauge' } : undefined),
  };
  // The text of the mutated file in each scratch tree, by the tree's folder.
  const trees = new Map<string, string>();
  let stop: (() => void) | undefined;
  const scratch: CommitTree = async (commit, use, options = {}) => {
    const path = `/scratch/${trees.size + 1}`;
    let content = code;
    try {
      if (options.edit !== undefined) content = options.edit.rewrite(code);
    } finally {
      // Recorded even when the edit cannot be applied, so a tree opened for a survivor that has no
      // usable edit shows.
      trees.set(path, content);
      opened.push({ commit, file: options.edit?.file, content });
    }
    if (unmakable !== undefined && content.includes(unmakable)) {
      throw new Error('the scratch tree could not be made');
    }
    if (stopOnEdit && options.edit !== undefined) stop?.();
    return use(path);
  };
  const tapIn = (folder: string): string => {
    const [, content = code] = [...trees].find(([path]) => folder.startsWith(path)) ?? [];
    if (reportOf !== undefined) return reportOf(content);
    if (folder.startsWith(redTree)) return tapOf(added, failsOnCode);
    return tapOf(added, failsOn(content));
  };
  const first = attemptStartedAt('gauge', 1, baseCommit, {
    output: { tests: firstTests, regressionTests: [] },
  });
  const runner = createCheckRunner({
    state: () => fold(eventsOf(mutants, route, rewound, refused, output, first)),
    checks,
    repositoryChecks: () => ({
      build: null,
      typecheck: null,
      lint: null,
      format: null,
      test: 'npm test',
    }),
    testReport: () => ({ format: 'tap' }),
    exec: (_line, _args, { cwd }) =>
      Promise.resolve({
        exitCode: tapIn(cwd).includes('not ok') ? 1 : 0,
        stdout: '',
        stderr: '',
        output: '',
      }),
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
    tree: tree ?? (() => scratch),
  });
  const started = runner.start({
    ref: { ...ref, attempt: proving },
    limits: { outDoc: { file: 'out.md', schema: undefined as never } },
  });
  stop = started.stop;
  return started.ended;
};

/** The trees opened with a survivor's edit, and those opened without one, as the unmutated run is. */
const editedIn = (opened: readonly Opened[]): Opened[] =>
  opened.filter(({ file }) => file !== undefined);
const plainIn = (opened: readonly Opened[]): Opened[] =>
  opened.filter(({ file }) => file === undefined);

const failedWith = (reason: string) => ({ kind: 'failed', retryable: false, reason });
const refusal =
  'the red proof of step gauge failed: no test fails, so none shows the behaviour missing';

/** A test file of one test for each of `tests`, a name and its assertion, three lines each. */
const testFile = (...tests: [name: string, assertion: string][]): string =>
  tests.map(([name, assertion]) => `test('${name}', () => {\n${assertion}\n});\n`).join('');

/** A run of the tests `places` names, as node writes it: only a failing one has its place. */
const reportAt = (places: Record<string, string>, failing: readonly string[]): string =>
  [
    'TAP version 13',
    ...Object.entries(places).flatMap(([name, place], at) =>
      failing.includes(name)
        ? [
            `not ok ${at + 1} - ${name}`,
            '  ---',
            `  location: '${place}:1'`,
            "  code: 'ERR_ASSERTION'",
            "  error: 'expected the sum'",
            '  ...',
          ]
        : [`ok ${at + 1} - ${name}`],
    ),
    `1..${Object.keys(places).length}`,
    '',
  ].join('\n');

/** The tests that fail in each run: `always` on the round's code, `onAdd` once add subtracts. */
const failingIn =
  (onAdd: readonly string[], always: readonly string[] = []) =>
  (content: string): string[] => [...always, ...(content.includes('a - b') ? onAdd : [])];

const summed = '  assert.equal(add(1, 2), 3);';
const strongerSum = '  assert.equal(add(-1, -2), -3);';
const zero = '  assert.equal(add(0, 0), 0);';

/** The first round of a survivor round that strengthens one of its two tests. */
const firstTwoDiff = [
  'diff --git a/test/add.test.mjs b/test/add.test.mjs',
  '--- /dev/null',
  '+++ b/test/add.test.mjs',
  '@@ -0,0 +1,6 @@',
  "+test('adds two numbers', () => {",
  `+${summed}`,
  '+});',
  "+test('adds zero', () => {",
  `+${zero}`,
  '+});',
  '',
].join('\n');

/** A round that replaced the assertion of the first round's first test. */
const strengthenedFirst = [
  'diff --git a/test/add.test.mjs b/test/add.test.mjs',
  '--- a/test/add.test.mjs',
  '+++ b/test/add.test.mjs',
  '@@ -2 +2 @@',
  `-${summed}`,
  `+${strongerSum}`,
  '',
].join('\n');

const firstTestsAt = {
  'adds two numbers': 'test/add.test.mjs:1',
  'adds zero': 'test/add.test.mjs:4',
};

/**
 * A survivor round that strengthens `adds two numbers` of the first round and adds no test, with the
 * tests that fail in each run.
 */
const strengthensFirst = (fails: (content: string) => string[]) => ({
  added: [] as string[],
  firstTests: ['adds two numbers', 'adds zero'],
  firstDiff: firstTwoDiff,
  roundDiff: strengthenedFirst,
  startTexts: {
    'test/add.test.mjs': testFile(['adds two numbers', summed], ['adds zero', zero]),
  },
  tipTexts: {
    'test/add.test.mjs': testFile(['adds two numbers', strongerSum], ['adds zero', zero]),
  },
  reportOf: (content: string) => reportAt(firstTestsAt, fails(content)),
});

/**
 * A survivor round that strengthens `merges` of an older file and adds no test (`rewordedOlder`),
 * with the tests that fail in each run.
 */
const strengthensOlder = (fails: (content: string) => string[]) => ({
  added: [] as string[],
  roundDiff: rewordedOlder,
  startTexts: {
    'test/add.test.mjs': testFile(['adds two numbers', summed]),
    'test/old.test.mjs': testFile(['merges', '  assert.equal(merge(1), 1);']),
  },
  tipTexts: {
    'test/add.test.mjs': testFile(['adds two numbers', summed]),
    'test/old.test.mjs': testFile(['merges', "  assert.equal(merge(1), 1, 'merges');"]),
  },
  reportOf: (content: string) =>
    reportAt(
      { 'adds two numbers': 'test/add.test.mjs:1', merges: 'test/old.test.mjs:1' },
      fails(content),
    ),
});

/** `file`'s tests inside the group `arithmetic`. */
const grouped = (file: string): string =>
  `describe('arithmetic', () => {\n${file.replace(/^(?=.)/gm, '  ')}});\n`;

/** `reportAt`'s run with its tests inside the group `arithmetic`, which fails when one of them does. */
const groupedReportAt = (places: Record<string, string>, failing: readonly string[]): string => {
  const inner = reportAt(places, failing).split('\n').slice(1, -1);
  const group = Object.keys(places).some((name) => failing.includes(name))
    ? [
        'not ok 1 - arithmetic',
        '  ---',
        "  type: 'suite'",
        "  location: 'test/add.test.mjs:1:1'",
        "  failureType: 'subtestsFailed'",
        "  error: '1 subtest failed'",
        "  code: 'ERR_TEST_FAILURE'",
        '  ...',
      ]
    : ['ok 1 - arithmetic'];
  return [
    'TAP version 13',
    '# Subtest: arithmetic',
    ...inner.map((line) => `    ${line}`),
    ...group,
    '1..1',
    '',
  ].join('\n');
};

/** `strengthensFirst`, with the first round's two tests inside one group. */
const strengthensInGroup = (fails: (content: string) => string[]) => {
  const before = grouped(testFile(['adds two numbers', summed], ['adds zero', zero]));
  const after = grouped(testFile(['adds two numbers', strongerSum], ['adds zero', zero]));
  return {
    ...strengthensFirst(fails),
    firstDiff: [
      'diff --git a/test/add.test.mjs b/test/add.test.mjs',
      '--- /dev/null',
      '+++ b/test/add.test.mjs',
      '@@ -0,0 +1,8 @@',
      ...before
        .split('\n')
        .slice(0, -1)
        .map((line) => `+${line}`),
      '',
    ].join('\n'),
    roundDiff: [
      'diff --git a/test/add.test.mjs b/test/add.test.mjs',
      '--- a/test/add.test.mjs',
      '+++ b/test/add.test.mjs',
      '@@ -3 +3 @@',
      `-  ${summed}`,
      `+  ${strongerSum}`,
      '',
    ].join('\n'),
    startTexts: { 'test/add.test.mjs': before },
    tipTexts: { 'test/add.test.mjs': after },
    reportOf: (content: string) =>
      groupedReportAt(
        { 'adds two numbers': 'test/add.test.mjs:2', 'adds zero': 'test/add.test.mjs:5' },
        fails(content),
      ),
  };
};

/** A line of the program changed by a round. */
const codeDiff = [
  'diff --git a/src/add.mjs b/src/add.mjs',
  '--- a/src/add.mjs',
  '+++ b/src/add.mjs',
  '@@ -3 +3 @@',
  '-',
  '+export const one = 1;',
  '',
].join('\n');

/** A round whose one new test shows a real mistake: it fails on the code, and on every mutant. */
const mistaken = {
  added: ['shows a mistake'],
  failsOnCode: ['shows a mistake'],
  failsOn: () => ['shows a mistake'],
};

/** What a proven round carries: the tests that killed a mutant, and those that killed none. */
const verdictOf = (end: AttemptEnd): { shownBy?: string[]; killsNoMutant?: string[] } => {
  assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
  return end.ending.kind === 'succeeded'
    ? (end.ending.output as { shownBy?: string[]; killsNoMutant?: string[] })
    : {};
};

describe('the red proof of a Gauger round a mutant step sent back (ADR 1897)', () => {
  it('proves a round whose new test fails on a surviving mutant, naming that test', async () => {
    const end = await setup();
    assert.deepEqual(verdictOf(end).shownBy, ['adds negatives']);
  });

  it("applies each survivor's one-line edit in a scratch tree of the round's tip, and no killed mutant's", async () => {
    const opened: Opened[] = [];
    await setup({ mutants: [killedMultiply, survivedAdd], opened });
    const edited = editedIn(opened);
    assert.equal(edited.length, 1, JSON.stringify(opened));
    assert.equal(edited[0]?.commit, roundTip);
    assert.equal(edited[0]?.file, 'src/add.mjs');
    assert.equal(
      edited[0]?.content,
      code.replace('export const add = (a, b) => a + b;', 'export const add = (a, b) => a - b;'),
    );
  });

  it("makes one unmutated run of the round's tip to time the survivors by, however many survivors there are", async () => {
    const opened: Opened[] = [];
    await setup({ mutants: [survivedAdd, survivedClamp], opened });
    const plain = plainIn(opened);
    assert.equal(plain.length, 1, JSON.stringify(opened));
    assert.equal(plain[0]?.commit, roundTip);
    assert.equal(plain[0]?.content, code);
    assert.equal(editedIn(opened).length, 2, JSON.stringify(opened));
  });

  it('reports a new test that kills no mutant, and proves the round while another new test kills one', async () => {
    const end = await setup({ added: ['adds negatives', 'adds zero'] });
    const verdict = verdictOf(end);
    assert.deepEqual(verdict.shownBy, ['adds negatives']);
    assert.deepEqual(verdict.killsNoMutant, ['adds zero']);
  });

  it('names each new test that kills a survivor when different tests kill different survivors', async () => {
    const end = await setup({
      mutants: [survivedAdd, survivedClamp],
      added: ['adds negatives', 'clamps'],
      failsOn: (content) => [
        ...(content.includes('a - b') ? ['adds negatives'] : []),
        ...(content.includes('n > 10 ? n : 10') ? ['clamps'] : []),
      ],
    });
    const verdict = verdictOf(end);
    assert.deepEqual([...(verdict.shownBy ?? [])].sort(), ['adds negatives', 'clamps']);
    assert.deepEqual(verdict.killsNoMutant ?? [], []);
  });

  it('proves a round whose new test kills one survivor while the other survives', async () => {
    const opened: Opened[] = [];
    const end = await setup({ mutants: [survivedAdd, survivedClamp], opened });
    assert.deepEqual(verdictOf(end).shownBy, ['adds negatives']);
    assert.equal(
      editedIn(opened).length,
      2,
      'every survivor is run, so a test that kills none is known',
    );
  });

  it('records no survivor left for a round proven by its kill alone, though one survived', async () => {
    const end = await setup({ mutants: [survivedAdd, survivedClamp] });
    assert.deepEqual(verdictOf(end).shownBy, ['adds negatives']);
    assert.equal(end.survivorsLeft, undefined);
  });

  it('stops with the survivors named when no new test kills any', async () => {
    const end = await setup({ failsOn: () => [] });
    assert.equal(end.ending.kind, 'failed');
    if (end.ending.kind !== 'failed') return;
    assert.equal(end.ending.retryable, false);
    assert.match(end.ending.reason, /^the red proof of step gauge failed: /);
    assert.match(end.ending.reason, /src\/add\.mjs:1/);
    assert.match(end.ending.reason, /add subtracts/);
  });

  it('stops when the only survivor was recorded with no edit, as an older event does', async () => {
    const opened: Opened[] = [];
    const end = await setup({ mutants: [survivedWithoutEdit], opened });
    assert.equal(end.ending.kind, 'failed');
    if (end.ending.kind !== 'failed') return;
    assert.match(end.ending.reason, /src\/add\.mjs:1/);
    assert.equal(opened.length, 0);
  });

  it('stops when the only survivor was recorded with its original line but no replacement', async () => {
    const opened: Opened[] = [];
    const end = await setup({ mutants: [survivedWithoutReplacement], opened });
    assert.equal(end.ending.kind, 'failed');
    if (end.ending.kind !== 'failed') return;
    assert.match(end.ending.reason, /no new test fails on a surviving mutant/);
    assert.equal(opened.length, 0);
  });

  it('stops when the only survivor was recorded with its replacement but no original line', async () => {
    const opened: Opened[] = [];
    const end = await setup({ mutants: [survivedWithoutOriginal], opened });
    assert.equal(end.ending.kind, 'failed');
    if (end.ending.kind !== 'failed') return;
    assert.match(end.ending.reason, /no new test fails on a surviving mutant/);
    assert.equal(opened.length, 0);
  });

  it('stops when only an older test fails on the survivor, and a new test passes there', async () => {
    const end = await setup({
      failsOn: (content) => (content.includes('a - b') ? ['adds two numbers'] : []),
    });
    assert.equal(end.ending.kind, 'failed');
    if (end.ending.kind !== 'failed') return;
    assert.match(end.ending.reason, /no new test fails on a surviving mutant/);
  });

  it('names only the new test as showing the behaviour missing when an older test fails on the survivor too', async () => {
    const end = await setup({
      failsOn: (content) =>
        content.includes('a - b') ? ['adds two numbers', 'adds negatives'] : [],
    });
    const verdict = verdictOf(end);
    assert.deepEqual(verdict.shownBy, ['adds negatives']);
    assert.deepEqual(verdict.killsNoMutant ?? [], []);
  });

  it('leaves a survivor unjudged, with its reason, when no scratch tree can be made, and does not refuse the round', async () => {
    const end = await setup({
      tree: () => async () => {
        throw new Error('the scratch tree could not be made');
      },
    });
    assert.equal(end.ending.kind, 'blocked', JSON.stringify(end.ending));
    if (end.ending.kind !== 'blocked') return;
    assert.match(end.ending.summary, /add subtracts/);
    assert.match(end.ending.summary, /the scratch tree could not be made/);
  });

  it('stops, naming the survivor, when its run did not run and no new test kills another', async () => {
    const end = await setup({ mutants: [survivedMultiply], unmakable: 'a * b' });
    assert.equal(end.ending.kind, 'blocked', JSON.stringify(end.ending));
    if (end.ending.kind !== 'blocked') return;
    assert.match(end.ending.summary, /add multiplies/);
    assert.match(end.ending.summary, /the scratch tree could not be made/);
  });

  it('proves the round by the survivor a new test kills when the run of another did not run: regression test', async () => {
    const end = await setup({ mutants: [survivedMultiply, survivedAdd], unmakable: 'a * b' });
    assert.deepEqual(verdictOf(end).shownBy, ['adds negatives']);
  });

  it('ends cancelled, proving nothing, when the attempt is stopped during the only survivor run', async () => {
    const end = await setup({ stopOnEdit: true });
    assert.equal(end.ending.kind, 'cancelled', JSON.stringify(end.ending));
  });

  it('runs no further survivor once the attempt is stopped, and ends cancelled', async () => {
    const opened: Opened[] = [];
    const end = await setup({ mutants: [survivedAdd, survivedClamp], stopOnEdit: true, opened });
    assert.equal(end.ending.kind, 'cancelled', JSON.stringify(end.ending));
    assert.equal(editedIn(opened).length, 1, JSON.stringify(opened));
  });

  it("proves a round red whose new test fails on the round's own code, not only on a mutant", async () => {
    const end = await setup({ failsOnCode: ['adds negatives'] });
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
  });

  it("names an older test that fails on the round's own code, with no survivor run", async () => {
    const opened: Opened[] = [];
    const end = await setup({ failsOnCode: ['adds two numbers'], opened });
    assert.equal(end.ending.kind, 'failed');
    if (end.ending.kind !== 'failed') return;
    assert.match(end.ending.reason, /: test "adds two numbers" fails on the round's own code/);
    assert.doesNotMatch(end.ending.reason, /no new test fails on a surviving mutant/);
    assert.equal(opened.length, 0);
  });

  it("proves a round that also tightens a line of the first round's tests when its new test kills a survivor", async () => {
    const end = await setup({ roundDiff: rewordedFirstRound + addedTests('adds negatives') });
    assert.deepEqual(verdictOf(end).shownBy, ['adds negatives']);
  });

  it("runs the survivor for a round that tightens a line of the first round's tests and adds no test, and refuses it for no kill", async () => {
    const opened: Opened[] = [];
    const end = await setup({
      roundDiff: rewordedFirstRound,
      added: [],
      declaresFirstTest: true,
      opened,
    });
    assert.ok(end.ending.kind === 'failed', JSON.stringify(end.ending));
    assert.ok(refusedForNoKill(end.ending), end.ending.reason);
    assert.equal(editedIn(opened).length, 1, JSON.stringify(opened));
  });

  it('proves a round that only strengthened an older test by the kill of a survivor, naming that test', async () => {
    const end = await setup(strengthensOlder(failingIn(['merges'])));
    assert.deepEqual(end.ending, { kind: 'succeeded', output: { shownBy: ['merges'] } });
  });

  it('a survivor round that strengthens a first-round test is proven by its kill', async () => {
    const end = await setup(strengthensFirst(failingIn(['adds two numbers'])));
    assert.deepEqual(end.ending, { kind: 'succeeded', output: { shownBy: ['adds two numbers'] } });
  });

  it('names only the strengthened test, not the failing group around it, as killing a survivor', async () => {
    const end = await setup(strengthensInGroup(failingIn(['adds two numbers'])));
    assert.deepEqual(verdictOf(end).shownBy, ['adds two numbers']);
  });

  it('counts no kill by a test in a file the strengthening round did not change', async () => {
    const end = await setup(strengthensOlder(failingIn(['adds two numbers'])));
    assert.ok(end.ending.kind === 'failed', JSON.stringify(end.ending));
    assert.ok(refusedForNoKill(end.ending), end.ending.reason);
  });

  it('stops, naming the survivor, when a round that strengthens a test has no run that could judge it', async () => {
    const end = await setup({
      ...strengthensFirst(failingIn(['adds two numbers'])),
      unmakable: 'a - b',
    });
    assert.ok(end.ending.kind === 'blocked', JSON.stringify(end.ending));
    assert.match(end.ending.summary, /add subtracts/);
    assert.match(end.ending.summary, /the scratch tree could not be made/);
  });

  it('refuses a round that strengthens a test and switches another off, though the stronger one kills', async () => {
    const skipping = [
      '@@ -4 +4 @@',
      "-test('adds zero', () => {",
      "+test.skip('adds zero', () => {",
      '',
    ].join('\n');
    const end = await setup({
      ...strengthensFirst(failingIn(['adds two numbers'])),
      roundDiff: strengthenedFirst + skipping,
    });
    assert.ok(end.ending.kind === 'failed', JSON.stringify(end.ending));
    assert.match(end.ending.reason, /skipped at test\/add\.test\.mjs:4, a line the step added/);
  });

  it('refuses a round that strengthens a test and also changes code, though the stronger one kills: regression test', async () => {
    const end = await setup({
      ...strengthensOlder(failingIn(['merges'])),
      roundDiff: rewordedOlder + codeDiff,
    });
    assert.ok(end.ending.kind === 'failed', JSON.stringify(end.ending));
    assert.doesNotMatch(end.ending.reason, /surviving mutant/);
  });

  it('proves a round red whose strengthened test fails on the code: regression test', async () => {
    const end = await setup(strengthensFirst(failingIn([], ['adds two numbers'])));
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
  });

  it('refuses a survivor round whose failing test lies beside the one it strengthened, unchanged', async () => {
    const end = await setup(strengthensFirst(failingIn([], ['adds zero'])));
    assert.ok(end.ending.kind === 'failed', JSON.stringify(end.ending));
    assert.match(end.ending.reason, /adds zero/);
  });

  it('a survivor round that breaks a test it did not touch is refused', async () => {
    const end = await setup({
      ...mistaken,
      reportOf: () =>
        reportAt(
          { 'adds two numbers': 'test/add.test.mjs:1', 'shows a mistake': 'test/old.test.mjs:4' },
          ['adds two numbers', 'shows a mistake'],
        ),
    });
    assert.ok(end.ending.kind === 'failed', JSON.stringify(end.ending));
    assert.match(end.ending.reason, /test "adds two numbers" fails/);
  });

  it('refuses a survivor round whose new test crashes on the code instead of failing by an assertion', async () => {
    const crashed = tapOf(mistaken.added, mistaken.failsOnCode)
      .replace("code: 'ERR_ASSERTION'", "code: 'ERR_TEST_FAILURE'")
      .replace("error: 'expected the sum'", "error: 'add is not a function'");
    const end = await setup({ ...mistaken, reportOf: () => crashed });
    assert.ok(end.ending.kind === 'failed', JSON.stringify(end.ending));
    assert.match(end.ending.reason, /new test "shows a mistake" fails on the round's own code/);
  });

  it('refuses a round whose failing new test shares its name with a failing test it did not touch', async () => {
    const untouched = [
      'not ok 1 - shows a mistake',
      '  ---',
      "  location: 'test/add.test.mjs:1:1'",
      "  code: 'ERR_ASSERTION'",
      "  error: 'expected the sum'",
      '  ...',
    ].join('\n');
    const report = tapOf(mistaken.added, mistaken.failsOnCode).replace(
      'ok 1 - adds two numbers',
      untouched,
    );
    const end = await setup({ ...mistaken, reportOf: () => report });
    assert.ok(end.ending.kind === 'failed', JSON.stringify(end.ending));
    assert.match(end.ending.reason, /new test "shows a mistake" fails on the round's own code/);
  });

  it('proves a round red by its new failing test though no survivor run could be made', async () => {
    const end = await setup({ ...mistaken, mutants: [survivedMultiply], unmakable: 'a * b' });
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
  });

  it('refuses a round whose new test fails on the code and that also switches a suite off: regression test', async () => {
    const roundDiff = `${addedTests('shows a mistake')}@@ -9,0 +13 @@\n+describe.skip('old suite', () => {});\n`;
    const end = await setup({ ...mistaken, roundDiff });
    assert.equal(end.ending.kind, 'failed', JSON.stringify(end.ending));
  });

  it('refuses a round whose new test fails on the code and that also changes code: regression test', async () => {
    const end = await setup({
      ...mistaken,
      roundDiff: addedTests('shows a mistake') + codeDiff,
    });
    assert.equal(end.ending.kind, 'failed', JSON.stringify(end.ending));
  });

  it('refuses a round that added a test when a Taster sent it, and opens no scratch tree: regression test', async () => {
    const opened: Opened[] = [];
    const end = await setup({ route: { from: 'taste-tests', why: 'findings' }, opened });
    assert.deepEqual(end.ending, failedWith(refusal));
    assert.equal(opened.length, 0);
  });

  it("refuses a round that added a test when the Cellarman's findings sent it, and opens no scratch tree: regression test", async () => {
    const opened: Opened[] = [];
    const end = await setup({ route: { from: 'implement', why: 'findings' }, opened });
    assert.deepEqual(end.ending, failedWith(refusal));
    assert.equal(opened.length, 0);
  });

  it("refuses a round that added a test when the mutant step's failed route sent it, and opens no scratch tree: regression test", async () => {
    const opened: Opened[] = [];
    const end = await setup({ route: { from: 'mutants', why: 'failed' }, opened });
    assert.deepEqual(end.ending, failedWith(refusal));
    assert.equal(opened.length, 0);
  });
});

// A survivor that is equivalent to the code (no test can tell the two apart) is answered by a
// dismissal with its reason, which commits nothing: a round that dismisses every survivor the mutant
// step sent it for and commits no test is proven by that, not refused for failing no test (#1965,
// batch #399).
describe('the red proof of a Gauger round that dismissed every survivor the mutant step sent it for (#1965)', () => {
  // The first round's test file declares its test at the round's start, so no test counts as added.
  const none = { roundDiff: '', added: [] as string[], declaresFirstTest: true };
  const dismissing = (...places: Record<string, string | number>[]): RoundOutput => ({
    status: 'done',
    summary: 'Dismissed',
    dispositions: places,
  });
  const dismissal = (
    fields: Record<string, string | number> = {},
  ): Record<string, string | number> => ({
    disposition: 'dismissed',
    file: 'src/add.mjs',
    line: 1,
    why: 'the swapped operands give the same sum, so no test can tell the two apart',
    ...fields,
  });
  const twoSurvivors = [survivedAdd, survivedClamp];

  it('proves a round that commits nothing and dismisses its only survivor', async () => {
    const end = await setup({ ...none, output: dismissing(dismissal()) });
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
  });

  it('proves a round that commits nothing and dismisses each of two survivors', async () => {
    const end = await setup({
      ...none,
      mutants: twoSurvivors,
      output: dismissing(dismissal(), dismissal({ line: 2 })),
    });
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
  });

  it('proves a dismissal that names the mutant step as the finder', async () => {
    const end = await setup({ ...none, output: dismissing(dismissal({ step: 'mutants' })) });
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
  });

  it('proves a round that dismisses its only survivor and also adds a test no mutant fails, running no survivor', async () => {
    const opened: Opened[] = [];
    const end = await setup({ failsOn: () => [], output: dismissing(dismissal()), opened });
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
    assert.equal(editedIn(opened).length, 0, JSON.stringify(opened));
  });

  it('proves a round that dismisses a survivor no run could judge and also adds a test, instead of stopping', async () => {
    const opened: Opened[] = [];
    const end = await setup({
      mutants: [survivedMultiply],
      unmakable: 'a * b',
      output: dismissing(dismissal()),
      opened,
    });
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
    assert.equal(editedIn(opened).length, 0, JSON.stringify(opened));
  });

  it('proves the round red sent back after it refused the round that dismissed, and committed nothing again', async () => {
    const end = await setup({ ...none, refused: true, output: dismissing(dismissal()) });
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
  });

  it('refuses a round that commits nothing and dismisses nothing, as before: regression test', async () => {
    const end = await setup({ ...none });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('refuses a round that dismisses one of two survivors and answers the other with nothing: regression test', async () => {
    const end = await setup({ ...none, mutants: twoSurvivors, output: dismissing(dismissal()) });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('refuses a round whose dismissal is at a place no survivor is at: regression test', async () => {
    const end = await setup({ ...none, output: dismissing(dismissal({ line: 9 })) });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('refuses a round that left its survivor as there before the change, not dismissed: regression test', async () => {
    const end = await setup({
      ...none,
      output: dismissing(dismissal({ disposition: 'pre-existing' })),
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('refuses a round that dismissed a finding of another step at the survivor’s place: regression test', async () => {
    const end = await setup({ ...none, output: dismissing(dismissal({ step: 'taste-tests' })) });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('refuses a round a Taster sent whose out doc dismisses the place of a survivor: regression test', async () => {
    const end = await setup({
      ...none,
      route: { from: 'taste-tests', why: 'findings' },
      output: dismissing(dismissal()),
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });

  it('refuses a round the mutant step’s failed route sent whose out doc dismisses a survivor: regression test', async () => {
    const end = await setup({
      ...none,
      route: { from: 'mutants', why: 'failed' },
      output: dismissing(dismissal()),
    });
    assert.deepEqual(end.ending, failedWith(refusal));
  });
});

// A rewind to a step past the Gauger puts the batch on code that survivors were found in: the round
// the mutant step's findings route then sends back is the first success of the new run, and is
// proven by the kill of a survivor as any round that step sent back, the run before's last round
// being its first.
describe('the red proof of a Gauger round the mutant step sent back after a rewind to green (#1937)', () => {
  it('a Gauger round the mutant step sent back after a rewind to green is proven by its kill', async () => {
    const end = await setup({ rewound: true });
    assert.deepEqual(verdictOf(end).shownBy, ['adds negatives']);
  });

  it("applies the survivor's one-line edit in a scratch tree of the round's tip after a rewind to green", async () => {
    const opened: Opened[] = [];
    await setup({ rewound: true, opened });
    const edited = editedIn(opened);
    assert.equal(edited.length, 1, JSON.stringify(opened));
    assert.equal(edited[0]?.commit, roundTip);
    assert.equal(edited[0]?.file, 'src/add.mjs');
  });

  it('names the survivors when no new test fails on any after a rewind to green', async () => {
    const end = await setup({ rewound: true, failsOn: () => [] });
    assert.equal(end.ending.kind, 'failed');
    if (end.ending.kind !== 'failed') return;
    assert.match(end.ending.reason, /no new test fails on a surviving mutant/);
    assert.match(end.ending.reason, /src\/add\.mjs:1/);
  });

  it("proves a round red whose new test fails on the round's own code after a rewind to green", async () => {
    const end = await setup({ rewound: true, failsOnCode: ['adds negatives'] });
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
  });

  it("proves a round that also tightens a line of the first round's tests when its new test kills a survivor after a rewind to green", async () => {
    const end = await setup({
      rewound: true,
      roundDiff: rewordedFirstRound + addedTests('adds negatives'),
    });
    assert.deepEqual(verdictOf(end).shownBy, ['adds negatives']);
  });

  it('refuses a round that added a test when a Taster sent it after a rewind to green, and opens no scratch tree: regression test', async () => {
    const opened: Opened[] = [];
    const end = await setup({
      rewound: true,
      route: { from: 'taste-tests', why: 'findings' },
      opened,
    });
    assert.deepEqual(end.ending, failedWith(refusal));
    assert.equal(opened.length, 0);
  });

  it("refuses a round that added a test when the mutant step's failed route sent it after a rewind to green, and opens no scratch tree: regression test", async () => {
    const opened: Opened[] = [];
    const end = await setup({ rewound: true, route: { from: 'mutants', why: 'failed' }, opened });
    assert.deepEqual(end.ending, failedWith(refusal));
    assert.equal(opened.length, 0);
  });
});

// The red step's own failure sends the round it refused back to the Gauger: that round is the round
// red refused, with the same sender, so the survivors the mutant step left are still the ones its
// new test must kill.
describe('the red proof of a Gauger round red sent back after a round the mutant step sent back (#1937)', () => {
  it('proves a round red sent back by the kill of a survivor, as the round red refused would have been', async () => {
    const end = await setup({ refused: true });
    assert.deepEqual(verdictOf(end).shownBy, ['adds negatives']);
  });

  it('applies the survivor’s one-line edit in a scratch tree of the tip of the round red sent back', async () => {
    const opened: Opened[] = [];
    await setup({ refused: true, opened });
    const edited = editedIn(opened);
    assert.equal(edited.length, 1, JSON.stringify(opened));
    assert.equal(edited[0]?.commit, tipOf(3));
    assert.equal(edited[0]?.file, 'src/add.mjs');
  });

  it('names the survivors when no new test fails on any, after red refused the round before', async () => {
    const end = await setup({ refused: true, failsOn: () => [] });
    assert.equal(end.ending.kind, 'failed');
    if (end.ending.kind !== 'failed') return;
    assert.match(end.ending.reason, /no new test fails on a surviving mutant/);
    assert.match(end.ending.reason, /src\/add\.mjs:1/);
  });

  it('proves a round red sent back whose new test fails on the round’s own code', async () => {
    const end = await setup({ refused: true, failsOnCode: ['adds negatives'] });
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
  });

  it('refuses a round red sent back that added a test after a Taster-sent round, and opens no scratch tree: regression test', async () => {
    const opened: Opened[] = [];
    const end = await setup({
      refused: true,
      route: { from: 'taste-tests', why: 'findings' },
      opened,
    });
    assert.deepEqual(end.ending, failedWith(refusal));
    assert.equal(opened.length, 0);
  });

  it('refuses a round red sent back that added a test after a round the mutant step’s failed route sent, and opens no scratch tree: regression test', async () => {
    const opened: Opened[] = [];
    const end = await setup({ refused: true, route: { from: 'mutants', why: 'failed' }, opened });
    assert.deepEqual(end.ending, failedWith(refusal));
    assert.equal(opened.length, 0);
  });
});

describe('what the batch does after the red proof of a survivor round (ADR 2127)', () => {
  const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  const { recipes } = loaded;
  const context: Context = {
    now: new Date('2026-10-18T12:00:00.000Z'),
    reminderMs: 48 * 3_600_000,
    routingMs: 3_600_000,
    recipes,
  };

  /** The events of a round sent back for the survivors of `mutants`, on deep-brew, red running. */
  const roundOf = (mutants: readonly MutantRecord[], refused = false): Event[] =>
    eventsOf(mutants, fromBrett, false, refused).map((event) =>
      event.type === 'batch.recipe_chosen' ? { ...event, recipe: 'deep-brew' } : event,
    );

  /** `events` with what `decide` records when the attempt `of` ends as `end`, as the driver says it. */
  const ended = (
    events: readonly Event[],
    of: { stepId: string; attempt: number },
    { session: _session, receipt: _receipt, outDoc: _outDoc, ...end }: AttemptEnd,
  ): Event[] => {
    const command = { kind: 'finish' as const, batchId: '12-1', ...of, ...end };
    const decision = decide(fold(events), command, context);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    return decision.kind === 'accepted' ? [...events, ...decision.events] : [];
  };

  const scheduledIn = (events: readonly Event[]): string[] =>
    [...(fold(events).batches.get('12-1')?.steps.values() ?? [])].flatMap((step) =>
      [...step.attempts.values()]
        .filter(({ phase }) => phase === 'scheduled')
        .map(({ attempt }) => `${step.id}#${attempt}`),
    );

  /** The scheduled attempt of `stepId`, started and ended with `end`. */
  const ran = (events: readonly Event[], stepId: string, end: AttemptEnd): Event[] => {
    const next = scheduledIn(events).find((each) => each.startsWith(`${stepId}#`));
    assert.ok(next !== undefined, `${stepId} is scheduled, not ${scheduledIn(events).join(', ')}`);
    const of = { stepId, attempt: Number(next.slice(stepId.length + 1)) };
    const started = eventBuilders['step.started']({
      batchId: '12-1',
      ...of,
      worktree: {
        repo: 'acme/api',
        path: `/work/acme.api/attempts/12-1/${stepId}/${of.attempt}`,
        branch: `foedrum/12-1/${stepId}/${of.attempt}`,
        commit: roundTip,
      },
    });
    return ended([...events, started], of, end);
  };

  const succeeded: AttemptEnd = { ending: { kind: 'succeeded', output: null } };

  /** The follow-up issues of a batch, filed by one effects pass after another, as the driver makes them. */
  const followUps = () => {
    const { host, issues } = mutantsHost();
    const effects = mutantsCapEffects({ recipes, host, subOrderLines: 1500 });
    const pass = async (events: Event[]): Promise<Event[]> => {
      let after = events;
      for (const key of effects.due(fold(after), '12-1')) {
        const encoded = effectKey.encode(key);
        if (fold(after).effects.has(encoded)) continue;
        await effects.target.find(encoded);
        const result = await effects.target.apply(encoded);
        after = [...after, eventBuilders['effect.applied']({ key: encoded, result })];
      }
      return after;
    };
    const bodies = (): string[] => issues().map(({ body }) => body ?? '');
    return { bodies, pass };
  };

  /** `events`, then the batch on tap with its pull request, which merged. */
  const merged = (events: readonly Event[]): Event[] => {
    const pullRequest = 'https://github.com/acme/api/pull/7';
    return [
      ...events,
      eventBuilders['batch.on_tap']({ batchId: '12-1', pullRequests: [pullRequest] }),
      eventBuilders['pull_request.ended']({ batchId: '12-1', pullRequest, state: 'merged' }),
    ];
  };

  /**
   * The batch from the red proof of the refused round on to its final review, the mutants step's
   * next run ending as `secondRun`; the follow-up bodies filed on the way.
   */
  const toTheReview = async (
    refusedRound: Event[],
    refusedEnd: AttemptEnd,
    secondRun: AttemptEnd,
  ): Promise<string[]> => {
    const { bodies, pass } = followUps();
    const red = { stepId: 'red', attempt: 1 };
    let events = await pass(ended(refusedRound, red, refusedEnd));
    assert.deepEqual(scheduledIn(events), ['taste-tests#1']);
    for (const stepId of ['taste-tests', 'implement', 'fine', 'green']) {
      events = await pass(ran(events, stepId, succeeded));
    }
    events = await pass(ran(events, 'mutants', secondRun));
    for (const stepId of ['docs', 'taste']) events = await pass(ran(events, stepId, succeeded));
    await pass(merged(events));
    return bodies();
  };

  const listed = (bodies: readonly string[], description: string): number =>
    bodies.join('\n').split(description).length - 1;

  it("goes on when a survivor round's tests kill no survivor, and files those survivors", async () => {
    const end = await setup({ failsOn: () => [] });
    // The next run proposes another mutant, which the tests kill.
    const bodies = await toTheReview(roundOf([survivedAdd]), end, {
      ...succeeded,
      mutants: [killedMultiply],
    });
    assert.equal(listed(bodies, 'add subtracts'), 1, bodies.join('\n'));
    assert.match(bodies.join('\n'), /src\/add\.mjs:1:/);
  });

  it('files no survivor of the run that sent the refused round that a later run killed', async () => {
    const mutants = [survivedAdd, survivedClamp];
    const end = await setup({ mutants, failsOn: () => [] });
    const bodies = await toTheReview(roundOf(mutants), end, {
      ...succeeded,
      mutants: [{ ...survivedAdd, verdict: { kind: 'killed', by: 'adds two numbers' } }],
    });
    assert.equal(listed(bodies, 'clamp keeps the larger'), 1, bodies.join('\n'));
    assert.equal(listed(bodies, 'add subtracts'), 0, bodies.join('\n'));
  });

  it('lists each survivor the refused round left once, when the next run finds only one of them surviving again', async () => {
    const mutants = [survivedAdd, survivedClamp];
    const end = await setup({ mutants, failsOn: () => [] });
    const bodies = await toTheReview(roundOf(mutants), end, {
      ending: {
        kind: 'blocked',
        blockerKind: 'findings',
        summary: 'the tests let a mutant survive',
        findings: [
          {
            file: 'src/add.mjs',
            line: 1,
            severity: 'major',
            why: 'the tests let a mutant survive: add subtracts',
            introduced: true,
            confidence: 1,
          },
        ],
      },
      mutants: [survivedAdd],
    });
    assert.equal(listed(bodies, 'add subtracts'), 1, bodies.join('\n'));
    assert.equal(listed(bodies, 'clamp keeps the larger'), 1, bodies.join('\n'));
  });

  it('goes on when the refused survivor round is one the red step had sent back once', async () => {
    const end = await setup({ refused: true, failsOn: () => [] });
    const events = ended(roundOf([survivedAdd], true), { stepId: 'red', attempt: 2 }, end);
    assert.equal(fold(events).batches.get('12-1')?.lane.kind, 'brewing');
    assert.deepEqual(scheduledIn(events), ['taste-tests#1']);
  });

  it('a survivor round whose new test fails on the code is proven red and goes on to implement', async () => {
    const end = await setup(mistaken);
    const red = ended(roundOf([survivedAdd]), { stepId: 'red', attempt: 1 }, end);
    assert.deepEqual(scheduledIn(red), ['taste-tests#1']);
    assert.deepEqual(scheduledIn(ran(red, 'taste-tests', succeeded)), ['implement#1']);
  });

  it('a survivor round that strengthens a test and kills nothing goes on', async () => {
    const end = await setup(strengthensOlder(failingIn([])));
    const bodies = await toTheReview(roundOf([survivedAdd]), end, {
      ...succeeded,
      mutants: [killedMultiply],
    });
    assert.equal(listed(bodies, 'add subtracts'), 1, bodies.join('\n'));
  });

  it('files the survivors no test killed after a survivor round proven by its failing test', async () => {
    const mutants = [survivedAdd, survivedClamp];
    const end = await setup({
      mutants,
      added: ['adds negatives', 'shows a mistake'],
      failsOnCode: ['shows a mistake'],
      failsOn: failingIn(['adds negatives'], ['shows a mistake']),
    });
    const bodies = await toTheReview(roundOf(mutants), end, {
      ...succeeded,
      mutants: [killedMultiply],
    });
    assert.equal(listed(bodies, 'clamp keeps the larger'), 1, bodies.join('\n'));
    assert.equal(listed(bodies, 'add subtracts'), 0, bodies.join('\n'));
  });

  it('files the survivor left after a survivor round proven by a strengthened test that fails', async () => {
    const end = await setup(strengthensFirst(failingIn([], ['adds two numbers'])));
    const bodies = await toTheReview(roundOf([survivedAdd]), end, {
      ...succeeded,
      mutants: [killedMultiply],
    });
    assert.equal(listed(bodies, 'add subtracts'), 1, bodies.join('\n'));
  });

  it('files a survivor that only the failing group around a strengthened failing test would count as killed', async () => {
    const end = await setup(strengthensInGroup(failingIn([], ['adds two numbers'])));
    const bodies = await toTheReview(roundOf([survivedAdd]), end, {
      ...succeeded,
      mutants: [killedMultiply],
    });
    assert.equal(listed(bodies, 'add subtracts'), 1, bodies.join('\n'));
  });

  it('sends a survivor round back when it kills no survivor and also switches a suite off: regression test', async () => {
    const roundDiff = `${addedTests('adds negatives')}@@ -9,0 +13 @@\n+describe.skip('old suite', () => {});\n`;
    const end = await setup({ roundDiff, failsOn: () => [] });
    const events = ended(roundOf([survivedAdd]), { stepId: 'red', attempt: 1 }, end);
    assert.deepEqual(scheduledIn(events), ['gauge#3']);
  });

  it('stays Stuck when no new test kills a survivor and one could not be judged: regression test', async () => {
    const end = await setup({ mutants: [survivedMultiply], unmakable: 'a * b' });
    const events = ended(roundOf([survivedMultiply]), { stepId: 'red', attempt: 1 }, end);
    assert.equal(fold(events).batches.get('12-1')?.lane.kind, 'stuck');
  });
});
