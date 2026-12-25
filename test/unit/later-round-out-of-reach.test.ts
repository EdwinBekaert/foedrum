// A removed line of a namesake the killing test cannot be: one under a group when the killing test's
// report states none, or one in a file whose path only ends as the killing test's does. Through
// createMappedProof on fakes; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { ReportedTest } from '../../src/formats/test-report.ts';
import { proveSurvivorRound, ran, testFile, worktreePath } from '../helpers/later-round-proof.ts';
import {
  fileText,
  junitMap,
  junitTests,
  newFile,
  provenByKill,
  proveRewritten,
  rewritten,
  tapTests,
  testcase,
  testsuite,
  weakenedAt,
} from '../helpers/later-round-reports.ts';

/** A top-level `works` a loop declares: no line quotes its name. */
const looped = [
  "for (const name of ['works']) {",
  '  it(name, () => {',
  '    assert.equal(add(1, 2), 3);',
  '  });',
  '}',
];

/** `looped` beside a quoted `works` under the group `opening` opens. */
const besideGroup = (opening: string): string[] => [
  ...looped,
  opening,
  "  it('works', () => {",
  '    assert.equal(clamp(12), 10);',
  '  });',
  '});',
];

/** node's TAP: the survivor fails the top-level `works`, at the loop's line. */
const tapReport = (root: string, survivorRun: boolean): ReportedTest[] =>
  tapTests(
    {
      name: 'works',
      ...(survivorRun ? { failsAt: { file: join(root, testFile), line: 2 } } : {}),
    },
    { name: 'clamping', of: [{ name: 'works' }] },
  );

/** node's JUnit of the same run: a file and no line on each test. */
const junitReport = (root: string, survivorRun: boolean): ReportedTest[] => {
  const works = { name: 'works', classname: 'test', file: join(root, testFile) };
  return junitTests(
    testsuite('clamping', testcase(works)),
    testcase({
      ...works,
      ...(survivorRun ? { failure: { message: 'boom', type: 'testCodeFailure' } } : {}),
    }),
  );
};

describe('a line under a group, when the report states none for the killing test', () => {
  for (const [how, report] of [
    ['TAP', tapReport],
    ['JUnit', junitReport],
  ] as const) {
    for (const [group, opening] of [
      ['a quoted group', "describe('clamping', () => {"],
      ['a group named by a variable', 'describe(suite, () => {'],
    ] as const) {
      it(`refuses it under ${group}, beside a loop's test of its name, on node's ${how}`, async () => {
        const end = await proveRewritten({
          lines: besideGroup(opening),
          to: { 8: '    clamp(12);' },
          report,
        });
        assert.deepEqual(end.ending, weakenedAt(testFile, 8));
      });
    }
  }

  it('accepts it when the run places the killing test at a line that quotes its name', async () => {
    const end = await proveRewritten({
      lines: [
        "const suite = 'addition';",
        'describe(suite, () => {',
        "  it('works', () => {",
        '    assert.equal(add(1, 2), 3);',
        '  });',
        '});',
        "for (const name of ['works']) {",
        '  it(name, () => {});',
        '}',
      ],
      to: { 4: '    assert.equal(add(-1, -2), -3);' },
      report: (root, survivorRun) =>
        tapTests(
          {
            name: 'addition',
            of: [
              {
                name: 'works',
                ...(survivorRun ? { failsAt: { file: join(root, testFile), line: 3 } } : {}),
              },
            ],
          },
          { name: 'works' },
        ),
    });
    provenByKill(end.ending, /works/);
  });

  it("accepts a line under no group, beside a loop's test of its name in a group", async () => {
    const end = await proveRewritten({
      lines: [
        "it('works', () => {",
        '  assert.equal(add(1, 2), 3);',
        '});',
        "describe('clamping', () => {",
        "  for (const name of ['works']) {",
        '    it(name, () => {});',
        '  }',
        '});',
      ],
      to: { 2: '  assert.equal(add(-1, -2), -3);' },
      report: junitReport,
    });
    provenByKill(end.ending, /works/);
  });
});

const nested = 'packages/x/test/add.test.mjs';
const zero = ["test('zero', () => {", '  expect(add(0, 0)).toBe(0);', '});'];
const stronger = '  expect(add(-1, 1)).toBe(0);';
const weaker = '  add(0, 0);';

/** Two modules, the root's and one in `packages/x`, each with a test file of one path from it. */
const twoModules = junitMap(
  { name: 'api', tests: ['test/**'] },
  { name: 'x', tests: ['packages/x/test/**'] },
);

/** The round that writes `to[path]` over line 2 of the first round's files of one `zero` each. */
const twoFolders = (to: Readonly<Record<string, string>>) => {
  const changed = [testFile, nested].map((path) => {
    const line = to[path];
    const change =
      line === undefined
        ? { round: '', after: fileText(zero) }
        : rewritten(path, zero, { 2: line });
    return { path, ...change };
  });
  return {
    first: newFile(testFile, zero) + newFile(nested, zero),
    round: changed.map(({ round }) => round).join(''),
    files: Object.fromEntries(
      changed.map(({ path, after }) => [path, { before: fileText(zero), after }]),
    ),
    listed: ['src/add.mjs', testFile, nested],
  };
};

/** vitest's JUnit of `count` tests of one path, `zero` in its module's `test/add.test.mjs`. */
const vitest = (fails: boolean, count = 1): ReportedTest[] => {
  const failure = { message: 'expected -1 to be 0', type: 'AssertionError' };
  const test = testcase({
    classname: testFile,
    name: 'zero',
    ...(fails ? { failure } : {}),
  });
  return junitTests(testsuite(testFile, ...Array<string>(count).fill(test)));
};

describe('a survivor round with a test file whose path ends as that of another', () => {
  it("refuses the other's line, when node places the killing test at its absolute path", async () => {
    const report = (root: string, survivorRun: boolean): ReportedTest[] =>
      tapTests(
        {
          name: 'zero',
          ...(survivorRun ? { failsAt: { file: join(root, testFile), line: 1 } } : {}),
        },
        { name: 'zero' },
      );
    const end = await proveSurvivorRound({
      ...twoFolders({ [testFile]: stronger, [nested]: weaker }),
      map: junitMap({ name: 'api', tests: ['test/**', 'packages/x/test/**'] }),
      onCode: report(worktreePath, false),
      mutated: ({ path }) => ran(report(path, true)),
    });
    assert.deepEqual(end.ending, weakenedAt(nested, 2));
  });

  it("refuses the other's line, when the classname places the killing test", async () => {
    const end = await proveSurvivorRound({
      ...twoFolders({ [testFile]: stronger, [nested]: weaker }),
      map: twoModules,
      module: 'api',
      onCode: vitest(false),
      mutated: () => ran(vitest(true), 'api'),
    });
    assert.deepEqual(end.ending, weakenedAt(nested, 2));
  });

  it("counts no test the classname places in one file among the other's", async () => {
    const end = await proveSurvivorRound({
      ...twoFolders({ [nested]: stronger }),
      map: twoModules,
      module: 'api',
      // Two rows of one name in the root's file, and the nested module's test of the same path.
      onCode: vitest(false, 2),
      mutated: ({ path }) => {
        const failure = { message: 'expected -1 to be 0', type: 'AssertionError' };
        const killer = { classname: testFile, name: 'zero', file: join(path, nested), failure };
        return ran(junitTests(testsuite(testFile, testcase(killer))), 'x');
      },
    });
    provenByKill(end.ending, /zero/);
  });

  it("accepts a line of the killing test, placed by a path from its module's folder", async () => {
    const report = (survivorRun: boolean): ReportedTest[] =>
      junitTests(
        testsuite(
          'x',
          testcase({
            name: 'zero',
            file: testFile,
            ...(survivorRun ? { failure: { message: 'boom' } } : {}),
          }),
        ),
      );
    const { round, after } = rewritten(nested, zero, { 2: stronger });
    const end = await proveSurvivorRound({
      first: newFile(nested, zero),
      round,
      files: { [nested]: { before: fileText(zero), after } },
      listed: ['src/add.mjs', nested],
      map: junitMap({ name: 'x', tests: ['packages/x/test/**'] }),
      onCode: report(false),
      mutated: () => ran(report(true)),
    });
    provenByKill(end.ending, /zero/);
  });
});
