// The test file a classname places a test in, where its report names none. Pure but for the list
// and the reads it is given, which are fakes.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { classnameFiles, placedByClassname } from '../../src/checks/classname-files.ts';
import type { MappedReport } from '../../src/checks/red-proof.ts';
import { effectiveMap } from '../../src/checks/test-map.ts';
import { junitMap, junitTests, testcase, testsuite } from '../helpers/later-round-reports.ts';

const read = junitMap({ name: 'api', tests: ['tests/**'] });
assert.ok(read.kind === 'map');
const modules = effectiveMap(read.map, undefined, { atBase: [], deleted: [] }, false);

const reportOf = (...classnames: string[]): MappedReport[] => [
  {
    tests: junitTests(
      testsuite('pytest', ...classnames.map((classname) => testcase({ classname, name: 'x' }))),
    ),
    other: '',
  },
];

/** The file each classname of `classnames` is placed in, when git lists `files`. */
const placesOf = async (
  files: Record<string, string>,
  classnames: string[],
  foldCase = false,
): Promise<(string | undefined)[]> => {
  const reports = reportOf(...classnames);
  const found = await classnameFiles(reports, {
    list: async () => ({ files: Object.keys(files) }),
    read: async (path) => ({ text: files[path] ?? '' }),
    modules,
    foldCase,
  });
  assert.ok('places' in found, JSON.stringify(found));
  return placedByClassname(reports, found.places).flatMap(({ tests }) =>
    tests.map(({ location }) => location?.file),
  );
};

describe('the file a classname places a test in', () => {
  it('takes no package of a module that is gone for its file', async () => {
    assert.deepEqual(
      await placesOf({ 'tests/x.py': '', 'tests/a.py': '' }, ['tests.x.test_gone']),
      [undefined],
    );
  });

  it('takes the classname of a path, with either separator', async () => {
    const files = { 'tests/add.test.mjs': '' };
    assert.deepEqual(await placesOf(files, ['tests\\add.test.mjs', 'add.test.mjs']), [
      'tests/add.test.mjs',
      undefined,
    ]);
  });

  it('takes no folder whose name only ends like the first folder of a path', async () => {
    const files = { 'tests/xunit/add.test.mjs': '' };
    assert.deepEqual(await placesOf(files, ['unit/add.test.mjs', 'xunit/add.test.mjs']), [
      undefined,
      'tests/xunit/add.test.mjs',
    ]);
  });

  it('compares in either case where the file system folds it', async () => {
    const files = { 'tests/Add.py': '' };
    assert.deepEqual(await placesOf(files, ['tests.add'], true), ['tests/Add.py']);
    assert.deepEqual(await placesOf(files, ['tests.add']), [undefined]);
  });

  it('finds a C# class written after a namespace or, when nested, after a +', async () => {
    const files = { 'tests/OuterTests.cs': 'public class Outer\n{\n    public class Inner\n' };
    assert.deepEqual(await placesOf(files, ['Calc.Outer+Inner', 'Calc.Outer']), [
      'tests/OuterTests.cs',
      'tests/OuterTests.cs',
    ]);
  });

  it('places a test in a class pytest writes inside another', async () => {
    const files = { 'tests/test_add.py': '' };
    assert.deepEqual(await placesOf(files, ['tests.test_add.TestOuter.TestInner']), [
      'tests/test_add.py',
    ]);
  });

  it('knows a C# class written after two attributes on its line', async () => {
    const files = {
      'tests/OuterTests.cs': '[Collection("db")] [Trait("kind", "slow")] public class Outer\n',
    };
    assert.deepEqual(await placesOf(files, ['Calc.Outer']), ['tests/OuterTests.cs']);
  });

  it('lists no file when every test has a place or no classname', async () => {
    const placed = testcase({ classname: 'tests.test_add', name: 'y', file: 'tests/test_add.py' });
    const found = await classnameFiles(
      [{ tests: junitTests(testsuite('s', testcase({ name: 'x' }), placed)), other: '' }],
      {
        list: () => assert.fail('nothing to place'),
        read: () => assert.fail('nothing to place'),
        modules,
        foldCase: false,
      },
    );
    assert.deepEqual(found, { places: new Map() });
  });

  it('says why when the files cannot be listed or read', async () => {
    const reports = reportOf('Calc.AddTests');
    const listing = await classnameFiles(reports, {
      list: async () => ({ error: 'no listing' }),
      read: () => assert.fail('nothing is listed'),
      modules,
      foldCase: false,
    });
    assert.deepEqual(listing, { error: 'no listing' });
    const reading = await classnameFiles(reports, {
      list: async () => ({ files: ['tests/AddTests.cs'] }),
      read: async () => ({ error: 'bad object' }),
      modules,
      foldCase: false,
    });
    assert.deepEqual(reading, { error: 'tests/AddTests.cs cannot be read: bad object' });
  });
});
