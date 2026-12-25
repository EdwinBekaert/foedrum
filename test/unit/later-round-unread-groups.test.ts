// Namesakes where the source does not spell out a group's name, and C# tests reported by their full
// display names. Pure; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lineOutsideTests, type MappedReport, testsAddedBy } from '../../src/checks/red-proof.ts';
import { unplacedReport } from '../helpers/added-tests.ts';

/**
 * The removed line of a `works` in `describe('arithmetic')`, asked of a test reported under
 * `arithmetic > addition`, whose namesake stands in a group that `opening` opens beside it.
 */
const outsideBeside = (...opening: string[]): number | undefined => {
  const lines = [
    "describe('arithmetic', () => {",
    "  it('works', () => {",
    '    assert.equal(clamp(12), 10);',
    '  });',
    ...opening,
    "    it('works', () => {",
    '      assert.equal(add(1, 2), 3);',
    '    });',
    '  });',
    '});',
  ];
  const killer = { name: 'works', groups: ['arithmetic', 'addition'] };
  return lineOutsideTests(lines.join('\n'), [3], [killer]);
};

describe('a line of a test whose namesake stands in a group the source does not name', () => {
  for (const [how, ...opening] of [
    ['a variable', '  describe(group, () => {'],
    ['a table', "  describe.each(operations)('%s', () => {"],
    ['a tagged table', '  describe.each`', '    name', "  `('$name', () => {"],
    ['a template literal with a hole', '  describe(`add${suffix}`, () => {'],
    ['a literal joined to more', "  describe('add' + suffix, () => {"],
    ['a name on the next line', '  describe(', "    'addition',", '    () => {'],
  ] as const) {
    it(`lies outside the killing test: ${how}`, () => {
      assert.equal(outsideBeside(...opening), 3);
    });
  }
});

describe('a line of a test whose namesake stands in a group the source names', () => {
  for (const [how, opening] of [
    ['in single quotes', "  describe('clamping', () => {"],
    ['in double quotes', '  describe.only("clamping", () => {'],
    ['in a template literal with a dollar sign', '  describe(`in $ and cents`, () => {'],
    ['with an escaped quote', "  describe('the clamp\\'s', () => {"],
  ] as const) {
    it(`is read by the groups it stands in: ${how}`, () => {
      // The line stands under `arithmetic` alone, as a test reported there does.
      const lines = [
        "describe('arithmetic', () => {",
        "  it('works', () => {",
        '    assert.equal(add(1, 2), 3);',
        '  });',
        opening,
        "    it('works', () => {",
        '      assert.equal(clamp(12), 10);',
        '    });',
        '  });',
        '});',
      ];
      const killer = { name: 'works', groups: ['arithmetic'] };
      assert.equal(lineOutsideTests(lines.join('\n'), [3], [killer]), undefined);
    });
  }
});

describe('a line of a test among namesakes the calls of its file group', () => {
  /** A `works` of `addition` and one of `clamping`, each in a group `call` opens. */
  const grouped = (call: string): string =>
    ['addition', 'clamping']
      .flatMap((group) => [
        `${call}('${group}', () => {`,
        "  it('works', () => {",
        '    assert.ok(run());',
        '  });',
        '});',
      ])
      .join('\n');
  const works = { name: 'works', groups: ['addition'] };

  for (const [how, call] of [
    ['a `suite`', 'suite'],
    ['a `describe` with a modifier', 'describe.only'],
  ] as const) {
    it(`is told apart from its namesake's by ${how}`, () => {
      // Line 3 is of \`addition\`, and line 8 of \`clamping\`.
      assert.equal(lineOutsideTests(grouped(call), [3, 8], [works]), 8);
    });
  }

  it('lies in no test reported under a group twice where the file opens it once', () => {
    /** `lines` in a `describe` of `addition`, indented as its body. */
    const inAddition = (lines: readonly string[]): string[] => [
      "describe('addition', () => {",
      ...lines.map((line) => `  ${line}`),
      '});',
    ];
    const once = inAddition(["it('works', () => {", '  assert.ok(run());', '});']);
    const twice = { name: 'works', groups: ['addition', 'addition'] };
    assert.equal(lineOutsideTests(inAddition(once).join('\n'), [4], [twice]), undefined);
    assert.equal(lineOutsideTests(once.join('\n'), [3], [twice]), 3);
  });
});

/** A C# class of one test method of each name in `methods`. */
const csharp = (type: string, ...methods: string[]): string =>
  [
    `public class ${type}`,
    '{',
    ...methods.map((method) => `    public void ${method}(int a)\n    {\n    }`),
    '}',
  ].join('\n');

/** A report of tests no line places, each of `[classname, name]`. */
const reported = (...tests: (readonly [string, string])[]): MappedReport[] =>
  unplacedReport(...tests.map(([, name]) => name)).map((report) => ({
    ...report,
    tests: report.tests.map((test, at) => ({ ...test, classname: String(tests[at]?.[0]) })),
  }));

const added = (reports: MappedReport[], ...atStart: string[]): string[] =>
  testsAddedBy(reports, [], '/work', false, atStart);

describe('C# tests reported by their full display names', () => {
  const older = ['Calc.AddTests', 'Calc.AddTests.Works'] as const;

  it('takes a method of a name an older class has for a new one', () => {
    const newer = ['Calc.ClampTests', 'Calc.ClampTests.Works'] as const;
    const diff = [
      { newPath: 'tests/ClampTests.cs', added: ['public class ClampTests'], removed: [] },
    ];
    assert.deepEqual(
      testsAddedBy(reported(newer, older), diff, '/work', false, [csharp('AddTests', 'Works')]),
      ['Calc.ClampTests > Calc.ClampTests.Works'],
    );
  });

  it('counts the rows of one method as the one declaration they share', () => {
    const rows = ['(a: 1)', '(a: 2)'].map(
      (row) => ['Calc.AddTests', `Calc.AddTests.Works${row}`] as const,
    );
    assert.deepEqual(added(reported(...rows), csharp('AddTests', 'Works')), []);
  });

  it('counts two classes that each declare the method as two older tests', () => {
    const other = ['Calc.ClampTests', 'Calc.ClampTests.Works'] as const;
    const files = [csharp('AddTests', 'Works'), csharp('ClampTests', 'Works')];
    assert.deepEqual(added(reported(older, other), ...files), []);
  });

  it('leaves a dotted name that a file quotes whole as its own', () => {
    const files = ["it('Math.max', () => {});\nit('Array.max', () => {});\n"];
    assert.deepEqual(added(unplacedReport('Math.max', 'Array.max'), ...files), []);
  });
});
