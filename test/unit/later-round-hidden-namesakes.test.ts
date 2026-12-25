// A removed line of a test that is only a namesake of the killing test: the killing test declared
// where no line shows its name, or twice in the same groups. Pure; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lineOutsideTests } from '../../src/checks/red-proof.ts';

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
});
