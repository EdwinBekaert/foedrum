// A file of a test area is named by its folder unless it is a helper, a fixture, a mock or a data
// file, told by the part of its path below the test area's root (ADR 1345).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isTestSupportFile } from '../../src/checks/gravity.ts';
import { namedTestFiles } from '../../src/checks/test-kinds.ts';
import { belowTestArea } from '../../src/checks/test-map.ts';
import { areaModule } from '../helpers/test-map-module.ts';

describe('namedTestFiles: a support folder above the test area is no folder of it (ADR 1345)', () => {
  it('names a file of a test area below a folder called helpers', () => {
    const modules = [areaModule('web', ['src/**/__tests__/**'])];
    const path = 'src/helpers/__tests__/format.js';
    assert.deepEqual([...namedTestFiles(modules, [path], false)], [['web', [path]]]);
  });

  it('names a file of a test area in a package folder called fixtures', () => {
    const modules = [areaModule('pkg', ['packages/fixtures/tests/**'])];
    const path = 'packages/fixtures/tests/add.py';
    assert.deepEqual([...namedTestFiles(modules, [path], false)], [['pkg', [path]]]);
  });

  it('names a file below a test area of a glob with a wildcard folder', () => {
    const modules = [areaModule('web', ['packages/*/tests/**'])];
    const path = 'packages/mocks/tests/add.py';
    assert.deepEqual([...namedTestFiles(modules, [path], false)], [['web', [path]]]);
  });

  it('leaves out a file of a fixtures folder inside the test area', () => {
    const modules = [areaModule('web', ['src/**/__tests__/**'])];
    assert.equal(namedTestFiles(modules, ['src/helpers/__tests__/fixtures/add.js'], false).size, 0);
  });

  it('finds the root of a test area in another case where case is folded', () => {
    const modules = [areaModule('pkg', ['packages/fixtures/tests/**'])];
    const path = 'Packages/Fixtures/tests/add.py';
    assert.deepEqual([...namedTestFiles(modules, [path], true)], [['pkg', [path]]]);
  });

  it('leaves out a fixture of a test area in upper case where case is folded', () => {
    const modules = [areaModule('web', ['tests/**'])];
    assert.equal(namedTestFiles(modules, ['Tests/Fixtures/add.py'], true).size, 0);
  });

  it('names a file whose name marks a test inside a helper or fixture folder', () => {
    const modules = [areaModule('web', ['__tests__/**'])];
    for (const path of ['__tests__/fixtures/add.test.js', '__tests__/helpers/test_build.py']) {
      assert.deepEqual([...namedTestFiles(modules, [path], false)], [['web', [path]]], path);
    }
  });
});

describe('isTestSupportFile: near misses of the name and folder it reads (ADR 1345)', () => {
  it('takes no folder or name for a support one when it only ends in a support word', () => {
    for (const path of [
      '__tests__/myhelpers/add.js',
      'tests/testfixtures/add.py',
      'tests/myhelper.py',
    ]) {
      assert.equal(isTestSupportFile(path), false, path);
    }
  });

  it('leaves out a file whose extension is no code, a data file of any kind, in any case', () => {
    for (const path of [
      'tests/data/expected.html',
      'tests/data/dump.SQL',
      'tests/data/logo.png',
      'tests/pytest.ini',
      'tests/data/.gitkeep',
      'tests/data/blob',
    ]) {
      assert.equal(isTestSupportFile(path), true, path);
    }
  });

  it('keeps a file of code, in any case, as no support file', () => {
    for (const path of ['tests/add.py', '__tests__/add.mjs', 'tests/Add.TS', 'spec/add.rb']) {
      assert.equal(isTestSupportFile(path), false, path);
    }
  });

  it('leaves out a helper, a fixture folder and a setup file in any case', () => {
    for (const path of [
      'tests/Helper.py',
      'tests/CONFTEST.py',
      'tests/__init__.py',
      'tests/Fixtures/x.py',
      'tests/__Mocks__/x.js',
    ]) {
      assert.equal(isTestSupportFile(path), true, path);
    }
  });
});

describe('belowTestArea', () => {
  it('gives the path whole when no folder of it is the root of its area', () => {
    const modules = [areaModule('web', ['**/*.py'])];
    assert.equal(belowTestArea(modules, 'a/helpers/x.py', false), 'a/helpers/x.py');
  });

  it('gives the path whole when no test glob matches it', () => {
    assert.equal(belowTestArea([areaModule('web', ['tests/**'])], 'src/x.py', false), 'src/x.py');
  });

  it('gives the path whole when a glob has no folder, as every segment is a wildcard', () => {
    assert.equal(
      belowTestArea([areaModule('web', ['**'])], 'fixtures/x.py', false),
      'fixtures/x.py',
    );
  });

  it('gives the part below the first folder the area root matches', () => {
    const modules = [areaModule('web', ['tests/**'])];
    assert.equal(belowTestArea(modules, 'tests/helpers/tests/x.py', false), 'helpers/tests/x.py');
  });
});
