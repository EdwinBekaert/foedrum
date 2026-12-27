// Where CFML's forms end: which names a `function` line declares, and which `.cfc` file of a test
// area is no test. Pure; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isTestSupportFile } from '../../src/checks/gravity.ts';
import { declaredIn } from '../../src/checks/red-proof.ts';
import { unplacedReport } from '../helpers/added-tests.ts';

/** The names, of `names` as a run reports them, that a line of `text` declares. */
const declared = (text: string, ...names: string[]): string[] => [
  ...declaredIn(
    unplacedReport(...names).flatMap(({ tests }) => tests),
    [text],
  ),
];

describe('the names a function line declares', () => {
  it('takes no function for a name that only starts with its name', () => {
    const text = 'function parse(text) {}';
    const names = ['parse() adds two numbers', 'parse()', 'parse rejects empty input', 'parse'];
    assert.deepEqual(declared(text, ...names), ['parse']);
  });

  it('reads the keyword in any case, as CFML does', () => {
    const text = '  Function testMore() {}\n  public void FUNCTION testSum() {}';
    assert.deepEqual(declared(text, 'testMore', 'testSum'), ['testMore', 'testSum']);
  });
});

describe('a .cfc file of a test area', () => {
  it('is support when it is the Application.cfc the engine loads for a folder', () => {
    for (const path of ['tests/Application.cfc', 'tests/specs/application.CFC']) {
      assert.equal(isTestSupportFile(path), true, path);
    }
  });

  it('is no support file for a name that only holds that one', () => {
    for (const path of ['tests/MyApplication.cfc', 'tests/Application.py']) {
      assert.equal(isTestSupportFile(path), false, path);
    }
  });
});
