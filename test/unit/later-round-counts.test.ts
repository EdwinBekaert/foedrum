// Which tests and files of a survivor round count when its survivors are run: a strengthened test
// beside an added one, and a helper outside the test map's areas. Through createMappedProof on
// fakes; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { TestRunEnd } from '../../src/checks/check-runner.ts';
import { createMappedProof } from '../../src/checks/mapped-proof.ts';
import { lineOutsideTests } from '../../src/checks/red-proof.ts';
import { readingOn } from '../../src/checks/setup.ts';
import { fold } from '../../src/engine/fold.ts';
import type { ReportedTest } from '../../src/formats/test-report.ts';
import type { MutantRecord } from '../../src/schemas/events.ts';
import { failed, fakeGit, ok } from '../helpers/attempt-worktrees.ts';
import { gitOnHistory, lineOf } from '../helpers/commit-history.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { attemptStartedAt, tipOf } from '../helpers/gauge-attempts.ts';
import { oneModuleMap } from '../helpers/red-proof-runner.ts';
import { clampSurvivor } from '../helpers/survivor-rounds.ts';

const deadlineAt = '2026-10-18T12:30:00.000Z';
/** The batch's base, where the first round started. */
const start = 'a'.repeat(40);
/** Where the code step ended and the round for the survivors started. */
const coded = 'c'.repeat(40);
const redStart = 'b'.repeat(40);
const testFile = 'test/add.test.mjs';

const addSurvivor: MutantRecord = {
  file: 'src/add.mjs',
  line: 1,
  description: 'add subtracts',
  original: 'export const add = (a, b) => a + b;',
  replacement: 'export const add = (a, b) => a - b;',
  verdict: { kind: 'survived' },
  durationMs: 0,
};

/** One text that holds each survivor's recorded line at its place, read for either file. */
const source = (() => {
  const lines = Array<string>(clampSurvivor.line).fill('');
  lines[0] = String(addSurvivor.original);
  lines[clampSurvivor.line - 1] = String(clampSurvivor.original);
  return `${lines.join('\n')}\n`;
})();

const patch = (path: string, from: string, ...hunk: string[]): string =>
  [`diff --git a/${path} b/${path}`, `--- ${from}`, `+++ b/${path}`, ...hunk, ''].join('\n');
const firstRound = patch(
  testFile,
  '/dev/null',
  '@@ -0,0 +1,3 @@',
  "+test('adds two numbers', () => {",
  '+  assert.equal(add(1, 2), 3);',
  '+});',
);
const strengthened = patch(
  testFile,
  `a/${testFile}`,
  '@@ -2 +2 @@',
  '-  assert.equal(add(1, 2), 3);',
  '+  assert.equal(add(-1, -2), -3);',
);
const addedTest = patch(
  testFile,
  `a/${testFile}`,
  '@@ -3,0 +4,3 @@',
  "+test('shows a mistake', () => {",
  '+  assert.equal(add(0, 0), 1);',
  '+});',
);
const changed = (path: string): string =>
  patch(path, `a/${path}`, '@@ -1 +1 @@', '-export const one = 0;', '+export const one = 1;');

/** A test file of one test for each of `tests`, a name and its assertion, three lines each. */
const testText = (...tests: [name: string, assertion: string][]): string =>
  tests.map(([name, assertion]) => `test('${name}', () => {\n${assertion}\n});\n`).join('');

/** A first round of two tests, and the file it left. */
const firstTwo = patch(
  testFile,
  '/dev/null',
  '@@ -0,0 +1,6 @@',
  "+test('adds two numbers', () => {",
  '+  assert.equal(add(1, 2), 3);',
  '+});',
  "+test('adds zero', () => {",
  '+  assert.equal(add(0, 0), 0);',
  '+});',
);
const twoText = testText(
  ['adds two numbers', '  assert.equal(add(1, 2), 3);'],
  ['adds zero', '  assert.equal(add(0, 0), 0);'],
);
/** `adds zero` without its assertion. */
const weakened = patch(
  testFile,
  `a/${testFile}`,
  '@@ -5 +5 @@',
  '-  assert.equal(add(0, 0), 0);',
  '+  add(0, 0);',
);
/** `adds zero` gone, and a new test that shows a mistake where it was. */
const replaced = patch(
  testFile,
  `a/${testFile}`,
  '@@ -4,3 +4,3 @@',
  "-test('adds zero', () => {",
  '-  assert.equal(add(0, 0), 0);',
  '-});',
  "+test('shows a mistake', () => {",
  '+  assert.equal(add(0, 0), 1);',
  '+});',
);
const appended = patch(
  testFile,
  `a/${testFile}`,
  '@@ -6,0 +7,3 @@',
  "+test('shows a mistake', () => {",
  '+  assert.equal(add(0, 0), 1);',
  '+});',
);

const placed = (name: string, line: number, result: ReportedTest['result']): ReportedTest => ({
  name,
  result,
  leaf: true,
  detail: '',
  location: { file: testFile, line },
  ...(result === 'failed' ? { assertion: true } : {}),
});
const older = (result: ReportedTest['result'] = 'passed') => placed('adds two numbers', 1, result);
const mistake = placed('shows a mistake', 4, 'failed');

/**
 * The red proof of a survivor round that changed `round`, whose own run reports `onCode` and whose
 * run of a tree with a survivor's edit reports what `mutated` says of that tree's source.
 */
const prove = async ({
  round,
  onCode = [older()],
  survivors = [addSurvivor],
  mutated = () => assert.fail('no survivor is run'),
  first = firstRound,
  startText = testText(['adds two numbers', '  assert.equal(add(1, 2), 3);']),
  unreadable,
}: {
  round: string;
  onCode?: ReportedTest[];
  survivors?: MutantRecord[];
  mutated?: (content: string) => ReportedTest[];
  /** The first round's own change. */
  first?: string;
  /** The test file as git reads it where the round started. */
  startText?: string;
  /** What git cannot read once the survivors ran: the round's change, or its test file. */
  unreadable?: 'change' | 'file';
}) => {
  let roundReads = 0;
  const [scheduled, started] = attemptStartedAt('mutants', 1, coded);
  assert.ok(scheduled && started);
  const events = [
    eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
    recipeChosenBy.label({ batchId: '12-1', recipe: 'nip', reason: 'l', source: 'label' }),
    ...attemptStartedAt('gauge', 1, start),
    scheduled,
    started,
    eventBuilders['step.finished']({
      batchId: '12-1',
      stepId: 'mutants',
      attempt: 1,
      outcome: { kind: 'failed', retryable: false, reason: 'blocked (findings): a mutant lived' },
      mutants: survivors,
    }),
    ...attemptStartedAt('gauge', 2, coded, { route: { from: 'mutants', why: 'findings' } }),
    ...attemptStartedAt('red', 1, redStart).slice(0, 2),
  ];
  const { git: reading } = fakeGit((_cwd, args) => {
    if (args[0] === 'cat-file' && args.includes(`${coded}:${testFile}`)) {
      return unreadable === 'file' ? failed('fatal: bad object') : ok(startText);
    }
    if (args[0] === 'cat-file') return ok(source);
    if (args.includes('--diff-filter=D')) return ok('');
    if (args[0] === 'ls-tree') return ok(`src/add.mjs\0${testFile}\0`);
    const range = args
      .flatMap((arg) => arg.split(/\.{2,3}/))
      .filter((arg) => /^[0-9a-f]{40}$/.test(arg))
      .join('..');
    if (range !== `${coded}..${tipOf(2)}`) return ok(first);
    // The third read of the round's change is the one that looks for its removed lines.
    roundReads += 1;
    if (unreadable === 'change' && roundReads === 3) return failed('fatal: bad object');
    return ok(round);
  });
  const { git } = gitOnHistory(lineOf(start, tipOf(1), coded, tipOf(2)), reading);
  const contents = new Map<string, string>();
  const { proveRed } = createMappedProof({
    git,
    clone: () => join('/work', 'acme.api', 'clone.git'),
    repositoryChecks: () => ({
      build: null,
      typecheck: null,
      lint: null,
      format: null,
      test: 'npm test',
    }),
    platform: 'linux',
    clock: () => new Date('2026-10-18T12:00:00.000Z'),
    reports: { clear: () => {}, read: () => ({ kind: 'missing' }) },
    testReportsOf: () => ({ reports: [{ tests: onCode, other: '' }] }),
    readingIn: (check, result) => readingOn(check, result, false),
    runCheck: async () => ({
      exitCode: onCode.some(({ result }) => result === 'failed') ? 1 : 0,
      stdout: '',
      stderr: '',
      output: '',
      durationMs: 0,
    }),
    prepare: () => undefined,
    testMap: {
      at: async () => oneModuleMap,
      reports: () => ({ paths: [] }),
      realPath: (path) => path,
      isFolder: () => false,
    },
    cellarman: (_recipe, stepId) => stepId === 'implement',
    scratch: {
      tree:
        () =>
        async (_commit, use, options = {}) => {
          const path = `/scratch/${contents.size + 1}`;
          contents.set(path, options.edit?.rewrite(source) ?? source);
          return use(path);
        },
      testRun: async ({ path }): Promise<TestRunEnd> => {
        const content = contents.get(path) ?? source;
        const tests = content === source ? onCode : mutated(content);
        return {
          kind: 'ran',
          reading: {
            result: 'exited',
            check: 'test',
            command: 'npm test',
            durationMs: 0,
            exitCode: tests.some(({ result }) => result === 'failed') ? 1 : 0,
            tail: '',
          },
          reports: [{ tests, other: '' }],
        };
      },
    },
  });
  const batch = fold(events).batches.get('12-1');
  assert.ok(batch);
  return proveRed(
    batch,
    { batchId: '12-1', stepId: 'red', attempt: 1 },
    { repo: 'acme/api', path: join('/work', 'red'), branch: 'red', commit: redStart },
    deadlineAt,
    'gauge',
    new AbortController().signal,
    async () => start,
  );
};

const killsAdd = (content: string): ReportedTest[] => [
  older(content.includes('a - b') ? 'failed' : 'passed'),
];
const noTestFails = {
  kind: 'failed',
  retryable: false,
  reason: 'the red proof of step gauge failed: no test fails, so none shows the behaviour missing',
};

describe('the survivors a survivor round leaves beside its own red test', () => {
  it('leaves out one that a passing test the round strengthened kills', async () => {
    const end = await prove({
      round: strengthened + addedTest,
      onCode: [older(), mistake],
      survivors: [addSurvivor, clampSurvivor],
      mutated: (content) => [...killsAdd(content), mistake],
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(end.survivorsLeft, [clampSurvivor]);
  });
});

describe('a survivor round that adds no test and also changes a file outside the test areas', () => {
  it('is proven by its kill when that file is a helper in no area', async () => {
    const end = await prove({
      round: strengthened + changed('helpers/sum.mjs'),
      mutated: killsAdd,
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: { shownBy: ['adds two numbers'] } });
  });

  it('runs no survivor when that file is a helper in a code area', async () => {
    const end = await prove({ round: strengthened + changed('src/helpers/sum.mjs') });
    assert.deepEqual(end.ending, noTestFails);
  });

  it('runs no survivor when that file is in no area and no helper', async () => {
    const end = await prove({ round: strengthened + changed('docs/sum.mjs') });
    assert.deepEqual(end.ending, noTestFails);
  });

  it('runs no survivor when the round changed the helper and no test file', async () => {
    const end = await prove({ round: changed('helpers/sum.mjs') });
    assert.deepEqual(end.ending, noTestFails);
  });
});

/** The refusal of a round that removed line `at` of the first round's outside the tests that count. */
const weakenedAt = (at: number) => ({
  kind: 'failed',
  retryable: false,
  reason: `the red proof of step gauge failed: a line the first round added is removed at ${testFile}:${at}, outside every test that fails on the round's code or on a survivor, so a red test may be weakened`,
});

describe('a survivor round that removes a line the first round added', () => {
  const zeroAt = (line: number) => placed('adds zero', line, 'passed');
  const redBesideWeakened = {
    round: weakened + appended,
    first: firstTwo,
    startText: twoText,
    onCode: [older(), zeroAt(4), placed('shows a mistake', 7, 'failed')],
    mutated: (content: string) => [...killsAdd(content), zeroAt(4)],
  };
  /** Strengthens `adds two numbers`, which then kills, and weakens `adds zero`, which does not. */
  const killBesideWeakened = {
    round: strengthened + weakened,
    first: firstTwo,
    startText: twoText,
    onCode: [older(), zeroAt(4)],
    mutated: (content: string) => [...killsAdd(content), zeroAt(4)],
  };

  it('refuses its own red test beside a weakened test that kills nothing', async () => {
    const end = await prove(redBesideWeakened);
    assert.deepEqual(end.ending, weakenedAt(5));
  });

  it('refuses its own red test where a test that kills nothing stood', async () => {
    const end = await prove({
      round: replaced,
      first: firstTwo,
      startText: twoText,
      onCode: [older(), placed('shows a mistake', 4, 'failed')],
      mutated: killsAdd,
    });
    assert.deepEqual(end.ending, weakenedAt(4));
  });

  it('refuses a kill beside a second, weakened test that kills nothing', async () => {
    const end = await prove(killBesideWeakened);
    assert.deepEqual(end.ending, weakenedAt(5));
  });

  it('accepts the line inside a test that kills a survivor', async () => {
    const end = await prove({
      ...killBesideWeakened,
      survivors: [addSurvivor, clampSurvivor],
      mutated: (content) => [
        ...killsAdd(content),
        placed('adds zero', 4, content.includes('n >= 10') ? 'failed' : 'passed'),
      ],
    });
    assert.deepEqual(end.ending, {
      kind: 'succeeded',
      output: { shownBy: ['adds two numbers', 'adds zero'] },
    });
  });

  for (const unreadable of ['change', 'file'] as const) {
    it(`stops when the ${unreadable} cannot be read for the removed lines`, async () => {
      const end = await prove({ ...killBesideWeakened, unreadable });
      assert.ok(end.ending.kind === 'blocked', JSON.stringify(end.ending));
      assert.match(end.ending.summary, /bad object/);
    });
  }
});

describe('the first removed line that lies in none of the tests named', () => {
  const text = [
    "import { add } from '../src/add.mjs';",
    "describe('arithmetic', () => {",
    "  it('adds', async () => {",
    '    try {',
    '      assert.equal(add(1, 2), 3);',
    '    } finally {',
    '      done();',
    '    }',
    '  });',
    "  it('clamps', () => {",
    "    assert.equal(add(2, 2), 4, 'adds');",
    '  });',
    '});',
    'def test_adds():',
    '    assert add(1, 2) == 3',
    'def test_adds_more():',
    '    assert add(2, 2) == 4',
    '',
  ].join('\n');

  it('is none for the lines of a named test, its opening line and a closing one included', () => {
    assert.equal(lineOutsideTests(text, [3, 5, 6, 7], ['adds']), undefined);
  });

  it('is a line of another test, though it quotes the name of a named one', () => {
    assert.equal(lineOutsideTests(text, [5, 11], ['adds']), 11);
  });

  it('is a line outside every test', () => {
    assert.equal(lineOutsideTests(text, [1], ['adds']), 1);
  });

  it('knows a Python test by its def line, and no longer name that starts with it', () => {
    assert.equal(lineOutsideTests(text, [15, 17], ['test_adds']), 17);
  });
});
