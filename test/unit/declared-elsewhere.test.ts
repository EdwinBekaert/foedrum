// Which reported tests the test files nothing changed declare: what tells a test a survivor round
// did not write from one it added. Pure; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { addedByNoLine, declaredIn } from '../../src/checks/red-proof.ts';
import { unplacedReport } from '../helpers/added-tests.ts';

/** The names, of `names` as a run reports them, that a line of `text` declares. */
const declared = (text: string, ...names: string[]): string[] => [
  ...declaredIn(
    unplacedReport(...names).flatMap(({ tests }) => tests),
    [text],
  ),
];

describe('the tests a file nothing changed declares', () => {
  it('knows a test call that quotes the name, under a modifier or not', () => {
    const text = 'it(\'adds\', () => {});\n  test.skip("clamps a sum", () => {});';
    assert.deepEqual(declared(text, 'clamps a sum', 'adds', 'floors'), ['clamps a sum', 'adds']);
  });

  it('knows a name reported after its groups by its last part', () => {
    assert.deepEqual(declared("it('adds', () => {});", 'addition > adds'), ['addition > adds']);
  });

  it('knows a test call whose template literal fits the name', () => {
    const text = 'it(`adds ${n} to zero`, () => {});';
    assert.deepEqual(declared(text, 'adds 2 to zero', 'adds 2 to one'), ['adds 2 to zero']);
  });

  it('knows a Python test by its def line, with a parameter or without', () => {
    const text = 'def test_zero(n):\n    pass';
    assert.deepEqual(declared(text, 'test_zero', 'test_zero[1-2]'), [
      'test_zero',
      'test_zero[1-2]',
    ]);
  });

  it('knows a C# method by a name that adds its class and arguments', () => {
    const text = '    public async Task Adds(int a)';
    assert.deepEqual(declared(text, 'Calc.AddTests.Adds(a: 1)'), ['Calc.AddTests.Adds(a: 1)']);
  });

  it('knows a Python or a C# test whose name holds a digit', () => {
    const text = 'def test_adds_2_numbers():\n    pass\n    public void Adds2Numbers()';
    const names = ['test_adds_2_numbers', 'Calc.AddTests.Adds2Numbers'];
    assert.deepEqual(declared(text, ...names), names);
  });

  it('knows a test a .cfc declares as a function of its whole name', () => {
    const text = [
      'component extends="testbox.system.BaseSpec" {',
      '  function testMore() {}',
      '  public void function testSum (required numeric a) {}',
      '  function testLessAndMore() {}',
      '  myfunction testWord() {}',
      '  testCall();',
      '}',
    ].join('\n');
    const names = ['testMore', 'testSum', 'testLess', 'testWord', 'testCall'];
    assert.deepEqual(declared(text, ...names), ['testMore', 'testSum']);
  });

  it('takes no name a line only quotes for a test of the file', () => {
    assert.deepEqual(declared("const name = 'adds';\nassert.equal(x, 'adds');", 'adds'), []);
  });
});

describe('the added tests no line of a change declares', () => {
  const diff = [{ newPath: 'test/add.test.mjs', added: ["it('adds', () => {});"], removed: [] }];

  it('are those of the added paths the change does not write', () => {
    const reports = unplacedReport('adds', 'floors', 'clamps');
    const found = addedByNoLine(reports, diff, ['adds', 'floors']);
    assert.deepEqual(
      found.map(({ name }) => name),
      ['floors'],
    );
  });

  it('include one whose name an added line holds only after a longer word than def', () => {
    const added = ['# redef floors(n) once the helper is gone'];
    const naming = [{ newPath: 'test/test_add.py', added, removed: [] }];
    const found = addedByNoLine(unplacedReport('floors'), naming, ['floors']);
    assert.deepEqual(
      found.map(({ name }) => name),
      ['floors'],
    );
  });
});
