// Which tests and files of a survivor round count when its survivors are run: a strengthened test
// beside an added one, and a helper outside the test map's areas. Through createMappedProof on
// fakes; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { lineOutsideTests } from '../../src/checks/red-proof.ts';
import type { ReportedTest } from '../../src/formats/test-report.ts';
import {
  addSurvivor,
  patch,
  proveSurvivorRound,
  ran,
  type SurvivorRound,
  strengthened,
  testFile,
} from '../helpers/later-round-proof.ts';
import {
  fileText,
  junitTests,
  newFile,
  noKill,
  proveRewritten,
  tapTests,
  testcase,
  testsuite,
} from '../helpers/later-round-reports.ts';
import { clampSurvivor } from '../helpers/survivor-rounds.ts';

/** One text that holds each survivor's recorded line at its place, read for either file. */
const source = (() => {
  const lines = Array<string>(clampSurvivor.line).fill('');
  lines[0] = String(addSurvivor.original);
  lines[clampSurvivor.line - 1] = String(clampSurvivor.original);
  return `${lines.join('\n')}\n`;
})();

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
 * The red proof of a survivor round that changed `round`, whose run of a tree with a survivor's edit
 * reports what `mutated` says of that tree's source.
 */
const prove = ({
  mutated,
  ...round
}: Omit<SurvivorRound, 'mutated' | 'source'> & {
  mutated?: (content: string) => ReportedTest[];
}) =>
  proveSurvivorRound({
    ...round,
    source,
    ...(mutated === undefined ? {} : { mutated: ({ content }) => ran(mutated(content)) }),
  });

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

describe('a survivor round that adds a test and fails none on its code', () => {
  it('does not count the kill of an older test in a file it changed', async () => {
    const holds = patch(
      testFile,
      `a/${testFile}`,
      '@@ -3,0 +4,3 @@',
      "+test('adds zero', () => {",
      '+  assert.equal(add(0, 0), 0);',
      '+});',
    );
    const zero = placed('adds zero', 4, 'passed');
    const end = await prove({
      round: strengthened + holds,
      onCode: [older(), zero],
      mutated: (content) => [...killsAdd(content), zero],
    });
    assert.deepEqual(end.ending, noKill);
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

describe('a survivor round whose two tests of one name in two groups both kill', () => {
  it('names the two once', async () => {
    const lines = ['a', 'b'].flatMap((group) => [
      `describe('${group}', () => {`,
      "  it('works', () => {});",
      '});',
    ]);
    const groupsFile = 'test/groups.test.mjs';
    const report = (root?: string) =>
      tapTests(
        { name: 'adds two numbers' },
        ...['a', 'b'].map((group, at) => ({
          name: group,
          of: [
            {
              name: 'works',
              ...(root === undefined
                ? {}
                : { failsAt: { file: join(root, groupsFile), line: at * 3 + 2 } }),
            },
          ],
        })),
      );
    const end = await proveSurvivorRound({
      round: newFile(groupsFile, lines),
      files: { [groupsFile]: { after: fileText(lines) } },
      listed: ['src/add.mjs', testFile, groupsFile],
      onCode: report(),
      mutated: ({ path }) => ran(report(path)),
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: { shownBy: ['works'] } });
  });
});

describe('the killing tests of one file that a report places at no line', () => {
  it('each cover the removed lines of their own', async () => {
    const lines = [
      'def test_a():',
      '    assert add(1, 2) == 3',
      'def test_b():',
      '    assert add(0, 0) == 0',
    ];
    const report = (failing: boolean) =>
      junitTests(
        testsuite(
          'pytest',
          ...['test_a', 'test_b'].map((name) =>
            testcase({
              classname: 'tests.test_add',
              name,
              ...(failing ? { failure: { message: 'assert 1 == 2' } } : {}),
            }),
          ),
        ),
      );
    const end = await proveRewritten({
      lines,
      to: { 2: '    assert add(-1, -2) == -3', 4: '    assert add(0, 5) == 5' },
      path: 'tests/test_add.py',
      report: (_root, survivorRun) => report(survivorRun),
    });
    assert.deepEqual(end.ending, {
      kind: 'succeeded',
      output: { shownBy: ['test_a', 'test_b'] },
    });
  });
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

  it('looks past a line that closes the options of a test and opens its body', () => {
    const options = [
      "it('adds', {",
      '  timeout: 1000,',
      '}, () => {',
      '  assert.equal(add(1, 2), 3);',
      '});',
      '',
    ].join('\n');
    assert.equal(lineOutsideTests(options, [4], ['adds']), undefined);
  });

  it('looks for a test under two groups by the last part of its reported name', () => {
    assert.equal(lineOutsideTests(text, [5], ['arithmetic > sums > adds']), undefined);
  });
});
