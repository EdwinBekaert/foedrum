// A removed line of a test that is only a namesake of the killing test: the killing test declared
// where no line shows its name, or twice in the same groups. Through lineOutsideTests, and through
// createMappedProof on fakes where only the run's report tells the two apart; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { lineOutsideTests, sightedIn } from '../../src/checks/red-proof.ts';
import { patch, proveSurvivorRound, ran, testFile } from '../helpers/later-round-proof.ts';
import {
  fileText,
  newFile,
  proveRewritten,
  type TapNode,
  tapTests,
  weakenedAt,
} from '../helpers/later-round-reports.ts';

/** A test that `node --test` reports as `addition > works`. */
const killer = { name: 'works', groups: ['addition'] };

/** Whether line `at` of `lines` lies outside the killing test. */
const outside = (lines: readonly string[], at: number): boolean =>
  lineOutsideTests(lines.join('\n'), [at], [killer]) === at;

/** A top-level `works`, whose second line is the removed one. */
const namesake = ["it('works', () => {", '  assert.equal(clamp(12), 10);', '});'];

describe('a line of the one test a line declares, reported under another group', () => {
  for (const [how, ...declaring] of [
    [
      'a subtest',
      "test('addition', async (t) => {",
      "  await t.test('works', () => {",
      '    assert.equal(add(1, 2), 3);',
      '  });',
      '});',
    ],
    [
      'a name on the next line',
      "describe('addition', () => {",
      '  it(',
      "    'works',",
      '    () => assert.equal(add(1, 2), 3),',
      '  );',
      '});',
    ],
    [
      'a loop variable',
      "describe('addition', () => {",
      "  for (const name of ['works']) {",
      '    it(name, () => assert.equal(add(1, 2), 3));',
      '  }',
      '});',
    ],
    ['a helper', "describe('addition', () => {", "  check('works', add(1, 2), 3);", '});'],
  ] as const) {
    it(`lies outside a killing test declared by ${how}`, () => {
      assert.equal(outside([...declaring, ...namesake], declaring.length + 2), true);
    });
  }

  it('lies outside it under a tagged table, which may be any group beside the one read', () => {
    const lines = [
      "describe('addition', () => {",
      '  describe.each`',
      '    sum',
      "  `('$sum', () => {",
      "    it('works', () => {",
      '      assert.equal(clamp(12), 10);',
      '    });',
      '  });',
      '});',
    ];
    assert.equal(outside(lines, 6), true);
  });
});

/**
 * The survivor round that weakens line `removed` of `lines`, a line of the namesake, on node's TAP:
 * both tests are reported, and only the one the survivor fails is placed, at line `killedAt`.
 */
const weakenNamesake = (
  lines: readonly string[],
  removed: number,
  killedAt: number,
  report: (failing: Pick<TapNode, 'failsAt'>) => TapNode[],
) =>
  proveRewritten({
    lines,
    to: { [removed]: '    clamp(12);' },
    report: (root, survivorRun) =>
      tapTests(
        ...report(survivorRun ? { failsAt: { file: join(root, testFile), line: killedAt } } : {}),
      ),
  });

describe('a line of a namesake of a killing test declared out of sight', () => {
  it('lies outside a top-level killing test named by a loop, beside a top-level namesake', async () => {
    const lines = [
      "for (const name of ['works']) {",
      '  it(name, () => {',
      '    assert.equal(add(1, 2), 3);',
      '  });',
      '}',
      "it('works', () => {",
      '  assert.equal(clamp(12), 10);',
      '});',
    ];
    const end = await weakenNamesake(lines, 7, 2, (failing) => [
      { name: 'works', ...failing },
      { name: 'works' },
    ]);
    assert.deepEqual(end.ending, weakenedAt(testFile, 7));
  });

  /** `addition > works` twice, the killing one first. */
  const inOneGroup = (failing: Pick<TapNode, 'failsAt'>): TapNode[] => [
    { name: 'addition', of: [{ name: 'works', ...failing }, { name: 'works' }] },
  ];

  it("lies outside a killing test hidden in the namesake's own group", async () => {
    const lines = [
      "describe('addition', () => {",
      "  for (const name of ['works']) {",
      '    it(name, () => assert.equal(add(1, 2), 3));',
      '  }',
      "  it('works', () => {",
      '    assert.equal(clamp(12), 10);',
      '  });',
      '});',
    ];
    const end = await weakenNamesake(lines, 6, 3, inOneGroup);
    assert.deepEqual(end.ending, weakenedAt(testFile, 6));
  });

  it("lies outside a killing test a helper declares in the namesake's own group", async () => {
    const lines = [
      'const adds = (name) => it(name, () => assert.equal(add(1, 2), 3));',
      "describe('addition', () => {",
      "  adds('works');",
      "  it('works', () => {",
      '    assert.equal(clamp(12), 10);',
      '  });',
      '});',
    ];
    const end = await weakenNamesake(lines, 5, 1, inOneGroup);
    assert.deepEqual(end.ending, weakenedAt(testFile, 5));
  });

  it('lies outside it once the round removed the namesake whole and no line declares the name', async () => {
    const lines = [
      "for (const name of ['works']) {",
      '  it(name, () => {',
      '    assert.equal(add(1, 2), 3);',
      '  });',
      '}',
      "it('works', () => {",
      '  assert.equal(clamp(12), 10);',
      '});',
    ];
    const added = '    assert.equal(add(-1, -2), -3);';
    const end = await proveSurvivorRound({
      first: newFile(testFile, lines),
      round: patch(
        testFile,
        `a/${testFile}`,
        '@@ -3,0 +4 @@',
        `+${added}`,
        '@@ -6,3 +6,0 @@',
        ...lines.slice(5).map((line) => `-${line}`),
      ),
      files: {
        [testFile]: {
          before: fileText(lines),
          after: fileText([...lines.slice(0, 3), added, ...lines.slice(3, 5)]),
        },
      },
      onCode: tapTests({ name: 'works' }),
      mutated: ({ path }) =>
        ran(tapTests({ name: 'works', failsAt: { file: join(path, testFile), line: 2 } })),
    });
    assert.deepEqual(end.ending, weakenedAt(testFile, 6));
  });

  it("lies outside it once the round renamed the namesake of the killing test's own group", async () => {
    const end = await proveRewritten({
      lines: [
        "describe('addition', () => {",
        "  for (const name of ['works']) {",
        '    it(name, () => assert.equal(add(1, 2), 3));',
        '  }',
        "  it('works', () => {",
        '    assert.equal(clamp(12), 10);',
        '  });',
        '});',
      ],
      to: { 5: "  it('clamps', () => {", 6: '    clamp(12);' },
      report: (root, survivorRun) =>
        tapTests({
          name: 'addition',
          of: [
            {
              name: 'works',
              ...(survivorRun ? { failsAt: { file: join(root, testFile), line: 3 } } : {}),
            },
            { name: 'clamps' },
          ],
        }),
    });
    assert.deepEqual(end.ending, weakenedAt(testFile, 5));
  });

  it("lies outside a killing test a subtest declares in the namesake's own group", async () => {
    const lines = [
      "describe('addition', () => {",
      "  it('works', () => {",
      '    assert.equal(clamp(12), 10);',
      '  });',
      '});',
      "test('addition', async (t) => {",
      "  await t.test('works', () => {",
      '    assert.equal(add(1, 2), 3);',
      '  });',
      '});',
    ];
    // node reports the describe and the test of one name as two groups of that name.
    const end = await weakenNamesake(lines, 3, 7, (failing) => [
      { name: 'addition', of: [{ name: 'works' }] },
      { name: 'addition', of: [{ name: 'works', ...failing }] },
    ]);
    assert.deepEqual(end.ending, weakenedAt(testFile, 3));
  });
});

describe('a removed line under headings the run read again', () => {
  const works = { name: 'works', groups: ['addition'] };
  /** The first line of `at` outside `works`, where the run read `after` of the file `before`. */
  const outsideAfter = (
    before: readonly string[],
    after: readonly string[],
    at: number,
  ): number | undefined =>
    lineOutsideTests(
      before.join('\n'),
      [at],
      sightedIn(after.join('\n'), [{ ...works, result: 'failed', leaf: true, detail: '' }]),
      [works],
    );
  /** `works` under a `describe` of `name`, written on the line after its bracket. */
  const wrapped = (name: string): string[] => [
    'describe(',
    `  '${name}',`,
    '  () => {',
    "    it('works', () => {",
    '      assert.equal(add(1, 2), 3);',
    '    });',
    '  },',
    ');',
  ];

  it('is another test’s where only the name on the line after `describe(` differs', () => {
    assert.equal(outsideAfter(wrapped('addition'), wrapped('addition'), 5), undefined);
    assert.equal(outsideAfter(wrapped('clamping'), wrapped('addition'), 5), 5);
  });

  it('is the test’s where the file only indents its group further', () => {
    const lines = [
      "describe('addition', () => {",
      "  it('works', () => {",
      '    assert.equal(add(1, 2), 3);',
      '  });',
      '});',
    ];
    const indented = lines.map((line) => `  ${line}`);
    assert.equal(outsideAfter(lines, indented, 3), undefined);
  });

  it('is judged by the groups where the name is declared twice, though one test can come from it', () => {
    const lines = [
      "describe('clamping', () => {",
      "  it('works', () => {",
      '    assert.equal(clamp(12), 10);',
      '  });',
      '});',
      "describe('addition', () => {",
      "  it('works', () => {",
      '    assert.equal(add(1, 2), 3);',
      '  });',
      '});',
    ];
    assert.equal(outsideAfter(lines, lines, 8), undefined);
    assert.equal(outsideAfter(lines, lines, 3), 3);
  });
});

describe('a line under a group the source does not name, of a test reported under none', () => {
  it('lies in it when it is the one reported test the line can make, and no file as run is given', () => {
    const text = [
      'describe(SUITE, () => {',
      "  it('works', () => {",
      '    assert.equal(add(1, 2), 3);',
      '  });',
      '});',
    ].join('\n');
    const works = { name: 'works' };
    assert.equal(lineOutsideTests(text, [3], [works], [works]), undefined);
  });
});

describe('a line of a name declared twice in the groups the report states', () => {
  const works = (value: string): string[] => [
    "  it('works', () => {",
    `    assert.equal(${value});`,
    '  });',
  ];
  const group = (...tests: string[]): string[] => ["describe('addition', () => {", ...tests, '});'];
  const [first, second] = [works('add(1, 2), 3'), works('clamp(12), 10')];

  for (const [how, lines, removed] of [
    ['one describe', group(...first, ...second), [3, 6]],
    ['two describes of one name', [...group(...first), ...group(...second)], [3, 8]],
  ] as const) {
    it(`lies outside, whichever of the two it is in: ${how}`, () => {
      assert.deepEqual(
        removed.map((at) => outside(lines, at)),
        [true, true],
      );
    });
  }

  it('lies outside the one test of the name the run still reports, under the other group', () => {
    const lines = [...group(...first), "describe('clamping', () => {", ...second, '});'];
    // The round removed the namesake, so the run of its code reports the killing test alone.
    assert.equal(lineOutsideTests(lines.join('\n'), [7], [killer], [killer]), 7);
  });
});
