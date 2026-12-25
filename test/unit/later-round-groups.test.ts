// Which first-round test a removed line of a survivor round lies in, when tests of one name stand in
// different groups: a describe, a suite or a class. Through createMappedProof on fakes; no process
// starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { ReportedTest } from '../../src/formats/test-report.ts';
import { testFile } from '../helpers/later-round-proof.ts';
import {
  junitTests,
  proveRewritten as prove,
  provenByKill,
  type TapNode,
  tapTests,
  testcase,
  testsuite,
  weakenedAt,
} from '../helpers/later-round-reports.ts';

const pythonFile = 'tests/test_add.py';

const twoDescribes = [
  "describe('addition', () => {",
  "  it('works', () => {",
  '    assert.equal(add(1, 2), 3);',
  '  });',
  '});',
  "describe('clamping', () => {",
  "  it('works', () => {",
  '    assert.equal(clamp(12), 10);',
  '  });',
  '});',
];
const stronger = '    assert.equal(add(-1, -2), -3);';
const weaker = '    clamp(12);';

/** node's TAP of `twoDescribes`: the survivor fails the test of `addition`. */
const nodeTap = (root: string, survivorRun: boolean): ReportedTest[] =>
  tapTests(
    {
      name: 'addition',
      of: [
        {
          name: 'works',
          ...(survivorRun ? { failsAt: { file: join(root, testFile), line: 2 } } : {}),
        },
      ],
    },
    { name: 'clamping', of: [{ name: 'works' }] },
  );

/** vitest's JUnit of `twoDescribes`: the file as classname, the groups in the name. */
const vitest = (_root: string, survivorRun: boolean): ReportedTest[] =>
  junitTests(
    testsuite(
      testFile,
      testcase({
        classname: testFile,
        name: 'addition > works',
        ...(survivorRun
          ? { failure: { message: 'expected -3 to be 3', type: 'AssertionError' } }
          : {}),
      }),
      testcase({ classname: testFile, name: 'clamping > works' }),
    ),
  );

const nestedDescribes = [
  "describe('arithmetic', () => {",
  "  describe('addition', () => {",
  "    it('works', () => {",
  '      assert.equal(add(1, 2), 3);',
  '    });',
  '  });',
  "  describe('clamping', () => {",
  "    it('works', () => {",
  '      assert.equal(clamp(12), 10);',
  '    });',
  '  });',
  '});',
];

/** node's JUnit of `nestedDescribes`: nested suites, classname `outer.inner`, a file on each. */
const nodeJunit = (root: string, survivorRun: boolean): ReportedTest[] => {
  const file = join(root, testFile);
  const inner = (group: string, fails: boolean) =>
    testsuite(
      group,
      testcase({
        name: 'works',
        classname: `arithmetic.${group}`,
        file,
        ...(fails ? { failure: { message: 'boom', type: 'testCodeFailure' } } : {}),
      }),
    );
  return junitTests(
    testsuite('arithmetic', inner('addition', survivorRun), inner('clamping', false)),
  );
};

const twoClasses = [
  'class TestAdd:',
  '    def test_zero(self):',
  '        assert add(0, 0) == 0',
  '    def test_sum(self):',
  '        assert add(1, 2) == 3',
  '',
  'class TestClamp:',
  '    def test_zero(self):',
  '        assert clamp(0) == 0',
];

/** pytest's JUnit of `twoClasses`: one flat suite, the class in the classname alone. */
const pytest = (_root: string, survivorRun: boolean): ReportedTest[] =>
  junitTests(
    testsuite(
      'pytest',
      testcase({
        classname: 'tests.test_add.TestAdd',
        name: 'test_zero',
        ...(survivorRun ? { failure: { message: 'assert -1 == 0' } } : {}),
      }),
      testcase({ classname: 'tests.test_add.TestAdd', name: 'test_sum' }),
      testcase({ classname: 'tests.test_add.TestClamp', name: 'test_zero' }),
    ),
  );

describe('a survivor round that removes a line of a test beside one of its name in another group', () => {
  it('refuses a line of the namesake, when a test of that name in another describe kills', async () => {
    const end = await prove({
      lines: twoDescribes,
      to: { 3: stronger, 8: weaker },
      report: nodeTap,
    });
    assert.deepEqual(end.ending, weakenedAt(testFile, 8));
  });

  it('accepts a line of the killing test itself, beside its namesake', async () => {
    const end = await prove({ lines: twoDescribes, to: { 3: stronger }, report: nodeTap });
    provenByKill(end.ending, /works/);
  });

  it('accepts a line of the killing test in a node JUnit round of nested suites', async () => {
    const end = await prove({
      lines: nestedDescribes,
      to: { 4: '      assert.equal(add(-1, -2), -3);' },
      report: nodeJunit,
    });
    provenByKill(end.ending, /works/);
  });

  it('refuses a line of the namesake in a node JUnit round of nested suites', async () => {
    const end = await prove({
      lines: nestedDescribes,
      to: { 9: '      clamp(12);' },
      report: nodeJunit,
    });
    assert.deepEqual(end.ending, weakenedAt(testFile, 9));
  });

  it('accepts a line of the killing test in a vitest round, whose groups stand in the name', async () => {
    const end = await prove({ lines: twoDescribes, to: { 3: stronger }, report: vitest });
    provenByKill(end.ending, /addition/);
  });

  it('refuses a line of the namesake in a vitest round', async () => {
    const end = await prove({ lines: twoDescribes, to: { 8: weaker }, report: vitest });
    assert.deepEqual(end.ending, weakenedAt(testFile, 8));
  });

  it('refuses a line of a pytest test whose namesake in another class of the file kills', async () => {
    const end = await prove({
      lines: twoClasses,
      to: { 3: '        assert add(-1, 1) == 0', 9: '        clamp(0)' },
      report: pytest,
      path: pythonFile,
    });
    assert.deepEqual(end.ending, weakenedAt(pythonFile, 9));
  });

  it("accepts a line of the killing class's own pytest test", async () => {
    const end = await prove({
      lines: twoClasses,
      to: { 3: '        assert add(-1, 1) == 0' },
      report: pytest,
      path: pythonFile,
    });
    provenByKill(end.ending, /test_zero/);
  });
});

/** `a > c > x` and `b > c > x`: the two differ in their outer group alone. */
const outerGroups = [
  "describe('a', () => {",
  "  describe('c', () => {",
  "    it('x', () => {",
  '      assert.equal(add(1, 2), 3);',
  '    });',
  '  });',
  '});',
  "describe('b', () => {",
  "  describe('c', () => {",
  "    it('x', () => {",
  '      assert.equal(clamp(12), 10);',
  '    });',
  '  });',
  '});',
];
const outerTap = (root: string, survivorRun: boolean): ReportedTest[] => {
  const inner = (outer: string, killed: boolean): TapNode => ({
    name: outer,
    of: [
      {
        name: 'c',
        of: [
          {
            name: 'x',
            ...(killed ? { failsAt: { file: join(root, testFile), line: 3 } } : {}),
          },
        ],
      },
    ],
  });
  return tapTests(inner('a', survivorRun), inner('b', false));
};

/** `a > x` and `a > b > x`: the second stands one group deeper. */
const deeperGroups = [
  "describe('a', () => {",
  "  it('x', () => {",
  '    assert.equal(add(1, 2), 3);',
  '  });',
  "  describe('b', () => {",
  "    it('x', () => {",
  '      assert.equal(clamp(12), 10);',
  '    });',
  '  });',
  '});',
];
/** vitest's JUnit of `deeperGroups`: the survivor fails the test named `killer`. */
const deeperVitest =
  (killer: 'a > x' | 'a > b > x') =>
  (_root: string, survivorRun: boolean): ReportedTest[] =>
    junitTests(
      testsuite(
        testFile,
        ...['a > x', 'a > b > x'].map((name) =>
          testcase({
            classname: testFile,
            name,
            ...(survivorRun && name === killer
              ? { failure: { message: 'expected -3 to be 3', type: 'AssertionError' } }
              : {}),
          }),
        ),
      ),
    );

/** Two tests of one name whose groups no line names. */
const unnamedGroups = [
  "const first = 'addition';",
  "const second = 'clamping';",
  'describe(first, () => {',
  "  it('works', () => {",
  '    assert.equal(add(1, 2), 3);',
  '  });',
  '});',
  'describe(second, () => {',
  "  it('works', () => {",
  '    assert.equal(clamp(12), 10);',
  '  });',
  '});',
];
const unnamedTap = (root: string, survivorRun: boolean): ReportedTest[] =>
  tapTests(
    {
      name: 'addition',
      of: [
        {
          name: 'works',
          ...(survivorRun ? { failsAt: { file: join(root, testFile), line: 4 } } : {}),
        },
      ],
    },
    { name: 'clamping', of: [{ name: 'works' }] },
  );

/** `a > x` and `a > a > x`: the second stands in a group of its group's own name. */
const repeatedGroups = [
  "describe('a', () => {",
  "  it('x', () => {",
  '    assert.equal(add(1, 2), 3);',
  '  });',
  "  describe('a', () => {",
  "    it('x', () => {",
  '      assert.equal(clamp(12), 10);',
  '    });',
  '  });',
  '});',
];
const repeatedTap = (root: string, survivorRun: boolean): ReportedTest[] =>
  tapTests({
    name: 'a',
    of: [
      { name: 'x' },
      {
        name: 'a',
        of: [
          {
            name: 'x',
            ...(survivorRun ? { failsAt: { file: join(root, testFile), line: 6 } } : {}),
          },
        ],
      },
    ],
  });

/** A `works` at the top level and one under a group no line names. */
const topNamesake = [
  "const group = 'addition';",
  "it('works', () => {",
  '  assert.equal(add(1, 2), 3);',
  '});',
  'describe(group, () => {',
  "  it('works', () => {",
  '    assert.equal(clamp(12), 10);',
  '  });',
  '});',
];
const topNamesakeTap = (root: string, survivorRun: boolean): ReportedTest[] =>
  tapTests(
    { name: 'works' },
    {
      name: 'addition',
      of: [
        {
          name: 'works',
          ...(survivorRun ? { failsAt: { file: join(root, testFile), line: 6 } } : {}),
        },
      ],
    },
  );

/** The survivor round that strengthens line `at + 1` of `lines`, whose `works` opens on line `at`. */
const strengthenOnly = (
  lines: readonly string[],
  at: number,
  report: (root: string, survivorRun: boolean) => ReportedTest[],
) => prove({ lines, to: { [at + 1]: stronger }, report });

describe('a survivor round that rewrites a line of the only test of its name', () => {
  for (const group of ['adds...', 'C++']) {
    it(`accepts a line of the only test of its name under a group named ${group} with a dotted classname`, async () => {
      const lines = [
        `describe('${group}', () => {`,
        "  it('works', () => {",
        '    assert.equal(add(1, 2), 3);',
        '  });',
        '});',
      ];
      // node's JUnit: the group as suite and classname, a file and no line.
      const end = await strengthenOnly(lines, 2, (root, survivorRun) =>
        junitTests(
          testsuite(
            group,
            testcase({
              name: 'works',
              classname: group,
              file: join(root, testFile),
              ...(survivorRun ? { failure: { message: 'boom', type: 'testCodeFailure' } } : {}),
            }),
          ),
        ),
      );
      provenByKill(end.ending, /works/);
    });
  }

  for (const [under, group, at, ...lines] of [
    [
      'a group name with an escaped quote',
      "the clamp's",
      3,
      "describe('arithmetic', () => {",
      "  describe('the clamp\\'s', () => {",
      "    it('works', () => {",
      '      assert.equal(add(1, 2), 3);',
      '    });',
      '  });',
      '});',
    ],
    [
      'a template group name',
      'adds sums',
      4,
      "const kind = 'sums';",
      "describe('arithmetic', () => {",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a line of code the check reads
      '  describe(`adds ${kind}`, () => {',
      "    it('works', () => {",
      '      assert.equal(add(1, 2), 3);',
      '    });',
      '  });',
      '});',
    ],
    [
      'a group name on the next line',
      'addition',
      5,
      "describe('arithmetic', () => {",
      '  describe(',
      "    'addition',",
      '    () => {',
      "      it('works', () => {",
      '        assert.equal(add(1, 2), 3);',
      '      });',
      '    },',
      '  );',
      '});',
    ],
  ] as const) {
    it(`accepts a line of the only test of its name nested under ${under}`, async () => {
      const end = await strengthenOnly(lines, at, (root, survivorRun) =>
        tapTests({
          name: 'arithmetic',
          of: [
            {
              name: group,
              of: [
                {
                  name: 'works',
                  ...(survivorRun ? { failsAt: { file: join(root, testFile), line: at } } : {}),
                },
              ],
            },
          ],
        }),
      );
      provenByKill(end.ending, /works/);
    });
  }

  /** A `works` under a group whose name stands on the next line, so no line that opens one names it. */
  const unspelled = [
    "describe('arithmetic', () => {",
    '  describe(',
    "    'addition',",
    '    () => {',
    "      it('works', () => {",
    '        assert.equal(add(1, 2), 3);',
    '      });',
    '    },',
    '  );',
    '});',
  ];

  it('accepts a line of the only test of its name, beside a group of that name', async () => {
    const lines = [...unspelled, "describe('works', () => {", "  it('clamps', () => {});", '});'];
    const end = await strengthenOnly(lines, 5, (root, survivorRun) =>
      tapTests(
        {
          name: 'arithmetic',
          of: [
            {
              name: 'addition',
              of: [
                {
                  name: 'works',
                  ...(survivorRun ? { failsAt: { file: join(root, testFile), line: 5 } } : {}),
                },
              ],
            },
          ],
        },
        { name: 'works', of: [{ name: 'clamps' }] },
      ),
    );
    provenByKill(end.ending, /works/);
  });

  it('accepts a line of the killing test in a test file whose name holds a capital', async () => {
    const path = 'test/Add.test.mjs';
    const end = await prove({
      lines: twoDescribes.slice(0, 5),
      to: { 3: stronger },
      path,
      report: (root, survivorRun) =>
        tapTests({
          name: 'addition',
          of: [
            {
              name: 'works',
              ...(survivorRun ? { failsAt: { file: join(root, path), line: 2 } } : {}),
            },
          ],
        }),
    });
    provenByKill(end.ending, /works/);
  });
});

describe('the groups a removed line must stand under, when the file declares a name twice', () => {
  it('refuses a line of a namesake that stands in a repeated group once', async () => {
    const end = await prove({
      lines: repeatedGroups,
      to: { 3: '    add(1, 2);' },
      report: repeatedTap,
    });
    assert.deepEqual(end.ending, weakenedAt(testFile, 3));
  });

  it('refuses a line of a top-level namesake when no line names the group of the killing test', async () => {
    const end = await prove({
      lines: topNamesake,
      to: { 3: '  add(1, 2);' },
      report: topNamesakeTap,
    });
    assert.deepEqual(end.ending, weakenedAt(testFile, 3));
  });

  it('refuses a line under another outer group than the killing test', async () => {
    const end = await prove({
      lines: outerGroups,
      to: { 4: '      assert.equal(add(-1, -2), -3);', 11: '      clamp(12);' },
      report: outerTap,
    });
    assert.deepEqual(end.ending, weakenedAt(testFile, 11));
  });

  it('accepts a line under each of the groups of the killing test, two deep', async () => {
    const end = await prove({
      lines: outerGroups,
      to: { 4: '      assert.equal(add(-1, -2), -3);' },
      report: outerTap,
    });
    provenByKill(end.ending, /x/);
  });

  it('refuses a line of a namesake that stands one group deeper than the killing test', async () => {
    const end = await prove({
      lines: deeperGroups,
      to: { 3: stronger, 7: '      clamp(12);' },
      report: deeperVitest('a > x'),
    });
    assert.deepEqual(end.ending, weakenedAt(testFile, 7));
  });

  it('refuses a line of a namesake that stands in fewer groups than the killing test', async () => {
    const end = await prove({
      lines: deeperGroups,
      to: { 3: '    add(1, 2);', 7: '      assert.equal(clamp(-12), 0);' },
      report: deeperVitest('a > b > x'),
    });
    assert.deepEqual(end.ending, weakenedAt(testFile, 3));
  });

  it("refuses a line when no line above either test names the killing test's group", async () => {
    const end = await prove({ lines: unnamedGroups, to: { 5: stronger }, report: unnamedTap });
    assert.deepEqual(end.ending, weakenedAt(testFile, 5));
  });

  it('accepts a line under a group no line names, when the file declares the name once', async () => {
    const end = await prove({
      lines: unnamedGroups.slice(0, 7),
      to: { 5: stronger },
      report: (root, survivorRun) =>
        tapTests({
          name: 'addition',
          of: [
            {
              name: 'works',
              ...(survivorRun ? { failsAt: { file: join(root, testFile), line: 4 } } : {}),
            },
          ],
        }),
    });
    provenByKill(end.ending, /works/);
  });
});
