import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  declarations,
  declares,
  type MappedReport,
  testsAddedBy,
} from '../../src/checks/red-proof.ts';
import type { DiffFile } from '../../src/formats/unified-diff.ts';

describe('declares: a test file declares a test name by a quote or a template literal (ADR 1702)', () => {
  const hole = `\${x}`;

  it('declares a name a template literal without a hole spells whole', () => {
    assert.equal(declares('test(`adds two numbers`, f);', 'adds two numbers'), true);
  });

  it('declares no name a template literal without a hole spells only in part: regression test', () => {
    assert.equal(declares('test(`adds two numbers`, f);', 'adds'), false);
  });

  it('declares a name that fits the parts around the holes of a later literal', () => {
    const text = `const a = \`one\`; test(\`adds ${hole} numbers\`, f);`;
    assert.equal(declares(text, 'adds two numbers'), true);
  });

  it('declares no name by a template literal that no test call opens, such as a message of only a hole: regression test', () => {
    const text = `assert.equal(a, b, \`${hole}\`); test('adds', f);`;
    assert.equal(declares(text, 'sums two numbers'), false);
  });

  it('declares a name that fits a literal an `it` call opens after a line break', () => {
    const text = `it(\n  \`adds ${hole} numbers\`, f);`;
    assert.equal(declares(text, 'adds two numbers'), true);
  });

  it('declares no name by a template literal a call named like a test but longer opens: regression test', () => {
    assert.equal(declares(`exit(\`adds ${hole} numbers\`);`, 'adds two numbers'), false);
    assert.equal(declares(`re.test(\`adds ${hole} numbers\`);`, 'adds two numbers'), false);
  });

  it('declares no name by a template literal a test call opens and never closes: regression test', () => {
    assert.equal(declares(`test(\`adds ${hole} numbers`, 'adds two numbers'), false);
  });

  it('declares a name that fits a literal after a backtick inside a quoted string', () => {
    const text = `const tick = '\`'; test(\`adds ${hole} numbers\`, f);`;
    assert.equal(declares(text, 'adds two numbers'), true);
  });

  it('declares no name by a template literal of one hole alone', () => {
    assert.equal(declares(`test(\`${hole}\`, f);`, 'adds two numbers'), false);
  });

  it('declares no name by a template literal of holes and marks alone', () => {
    assert.equal(declares(`test(\`${hole}: ${hole}\`, f);`, 'adds: two numbers'), false);
  });

  it('declares a name by a template literal whose only letter or digit outside its holes is a digit: regression test', () => {
    assert.equal(declares(`test(\`${hole}2\`, f);`, 'adds 2'), true);
  });

  it('declares a name by a template literal whose only text outside its holes is a letter: regression test', () => {
    assert.equal(declares(`test(\`${hole}s\`, f);`, 'adds'), true);
  });
});

describe('declarations: how many times a test file declares a test name (ADR 1702)', () => {
  const hole = `\${x}`;

  it('counts none for a name no quote and no literal spells', () => {
    assert.equal(declarations("test('merges', f);", 'adds two numbers'), 0);
  });

  it('counts one for a name quoted once', () => {
    assert.equal(declarations("test('adds two numbers', f);", 'adds two numbers'), 1);
  });

  it('counts two for a name quoted by two test calls', () => {
    const text = "test('adds two numbers', f);\ntest('adds two numbers', g);";
    assert.equal(declarations(text, 'adds two numbers'), 2);
  });

  it('counts a name quoted in two kinds of quote once for each', () => {
    const text = `test('adds two numbers', f);\ntest("adds two numbers", g);`;
    assert.equal(declarations(text, 'adds two numbers'), 2);
  });

  it('counts a quoting and a fitting template literal of a test call once for each', () => {
    const text = `test('adds two numbers', f);\ntest(\`adds ${hole} numbers\`, g);`;
    assert.equal(declarations(text, 'adds two numbers'), 2);
  });

  it('counts no template literal a test call does not open', () => {
    const text = `assert.equal(a, b, \`adds ${hole} numbers\`);\ntest('adds two numbers', f);`;
    assert.equal(declarations(text, 'adds two numbers'), 1);
  });
});

describe('testsAddedBy: a test is added only by a net new line that opens a test call', () => {
  const root = '/work/tree';
  /** A run that places none of its passing tests, as node's TAP does. */
  const unplaced = (...names: string[]): MappedReport[] => [
    {
      tests: names.map((name) => ({ name, result: 'passed' as const, leaf: true, detail: '' })),
      other: '',
    },
  ];
  const edit = (path: string, added: string[], removed: string[]): DiffFile => ({
    oldPath: path,
    newPath: path,
    added,
    removed,
    addedAt: added.map((_, index) => index + 3),
  });
  const atStart = ["it('adds two numbers', () => {});"];

  it('reads a renamed test, whose old opening line goes and new one comes, as no added test', () => {
    const diff = [
      edit(
        'test/a.test.ts',
        ["it('sums two numbers', () => {"],
        ["it('adds two numbers', () => {"],
      ),
    ];
    assert.deepEqual(testsAddedBy(unplaced('sums two numbers'), diff, root, false, atStart), []);
  });

  it("reads a test renamed to a name that holds ' > ', which only that edit declares whole, as no added test", () => {
    const diff = [edit('test/a.test.ts', ["it('keeps a > b', () => {"], ["it('keeps', () => {"])];
    const before = ["it('keeps', () => {});", "it('b', () => {});"];
    // `b`, an older test, is the last part of the new name.
    const reports = [...unplaced('b'), ...unplaced('keeps a > b')];
    assert.deepEqual(testsAddedBy(reports, diff, root, false, before), []);
  });

  it("tells a new test from an older namesake by a group that only the round's added lines open", () => {
    const added = ["describe('sums', () => {", "  it('adds two numbers', () => {});", '});'];
    const diff: DiffFile[] = [{ newPath: 'test/b.test.ts', added, removed: [] }];
    const older = unplaced('adds two numbers');
    const reports: MappedReport[] = [
      ...older,
      ...older.map((report) => ({
        ...report,
        tests: report.tests.map((test) => ({ ...test, groups: ['sums'] })),
      })),
    ];
    assert.deepEqual(testsAddedBy(reports, diff, root, false, atStart), [
      'sums > adds two numbers',
    ]);
  });

  it('reads a placed test whose declaration the round renamed as no added test', () => {
    const diff = [
      edit(
        'test/a.test.ts',
        ["it('sums two numbers', () => {"],
        ["it('adds two numbers', () => {"],
      ),
    ];
    const reports: MappedReport[] = [
      {
        tests: [
          {
            name: 'sums two numbers',
            result: 'failed',
            leaf: true,
            detail: '',
            location: { file: `${root}/test/a.test.ts`, line: 3 },
          },
        ],
        other: '',
      },
    ];
    assert.deepEqual(testsAddedBy(reports, diff, root, false, atStart), []);
  });

  it('reads a renamed test in one file as no added test beside a net new one in another', () => {
    const diff = [
      edit(
        'test/a.test.ts',
        ["it('sums two numbers', () => {"],
        ["it('adds two numbers', () => {"],
      ),
      edit('test/b.test.ts', ["it('subtracts two numbers', () => {"], []),
    ];
    const reports = unplaced('sums two numbers', 'subtracts two numbers');
    assert.deepEqual(testsAddedBy(reports, diff, root, false, atStart), ['subtracts two numbers']);
  });

  it('reads a test whose body the round rewrote, its opening line kept, as no added test: regression test', () => {
    const diff = [
      edit(
        'test/a.test.ts',
        ["it('adds two numbers', () => {", '  assert.equal(add(1, 2), 3);'],
        ["it('adds two numbers', () => {", '  assert.equal(add(1, 2), 4);'],
      ),
    ];
    assert.deepEqual(testsAddedBy(unplaced('adds two numbers'), diff, root, false, atStart), []);
  });

  it('still reads a net new opening line as an added test: regression test', () => {
    const diff = [edit('test/a.test.ts', ["it('subtracts two numbers', () => {"], [])];
    assert.deepEqual(testsAddedBy(unplaced('subtracts two numbers'), diff, root, false, atStart), [
      'subtracts two numbers',
    ]);
  });

  it('reads an unplaced test as older when a file at the start declared its name as often as the run reports it, beside a net new test: regression test', () => {
    // The older test sits in a file the round did not change, so no added line declares it.
    const diff = [edit('test/b.test.ts', ["it('subtracts two numbers', () => {"], [])];
    const reports = unplaced('adds two numbers', 'subtracts two numbers');
    assert.deepEqual(testsAddedBy(reports, diff, root, false, atStart), ['subtracts two numbers']);
  });

  it('reads an unplaced test as added when the run reports its name more often than a file at the start declared it: regression test', () => {
    const diff = [edit('test/b.test.ts', ["it('subtracts two numbers', () => {"], [])];
    const reports = unplaced('adds two numbers', 'adds two numbers', 'subtracts two numbers');
    assert.deepEqual(testsAddedBy(reports, diff, root, false, atStart), [
      'adds two numbers',
      'subtracts two numbers',
    ]);
  });
});
