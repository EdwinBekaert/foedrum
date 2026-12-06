// The language the testFiles command's runner gives a module whose test globs end with no
// extension: in a map of one module, or to a module with a Python file in the change (ADR 1507).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { namedTestFiles } from '../../src/checks/test-kinds.ts';
import { areaModule } from '../helpers/test-map-module.ts';

describe('namedTestFiles: the runner of the testFiles command (ADR 1507)', () => {
  const one = [areaModule('only', ['tests/**'])];
  const files = ['tests/run.sh', 'tests/add.py'];

  it('names only the .py files of every module of a map of Python modules whose globs have no extension', () => {
    const modules = [areaModule('a', ['pkg_a/tests/**']), areaModule('b', ['pkg_b/tests/**'])];
    assert.deepEqual(
      [
        ...namedTestFiles(
          modules,
          ['pkg_b/tests/run.sh', 'pkg_a/tests/run.sh', 'pkg_b/tests/add.py', 'pkg_a/tests/add.py'],
          false,
          'pytest {files}',
        ),
      ],
      [
        ['b', ['pkg_b/tests/add.py']],
        ['a', ['pkg_a/tests/add.py']],
      ],
    );
  });

  it('names a module’s run.sh when no .py file of the change is in its test area and the map has two modules', () => {
    const modules = [areaModule('a', ['pkg_a/tests/**']), areaModule('b', ['pkg_b/tests/**'])];
    assert.deepEqual(
      [
        ...namedTestFiles(
          modules,
          ['pkg_a/tests/add.py', 'pkg_b/tests/run.sh'],
          false,
          'pytest {files}',
        ),
      ],
      [
        ['a', ['pkg_a/tests/add.py']],
        ['b', ['pkg_b/tests/run.sh']],
      ],
    );
  });

  it('reads a .py file of the change in either case where the file system does not tell case apart', () => {
    const modules = [areaModule('a', ['pkg_a/tests/**']), areaModule('b', ['pkg_b/tests/**'])];
    assert.deepEqual(
      [
        ...namedTestFiles(
          modules,
          ['pkg_a/tests/run.sh', 'pkg_a/tests/Add.PY'],
          true,
          'pytest {files}',
        ),
      ],
      [['a', ['pkg_a/tests/Add.PY']]],
    );
  });

  it('leaves out a file of another language of a map of one module with no .py file in the change', () => {
    assert.equal(namedTestFiles(one, ['tests/run.sh'], false, 'pytest {files}').size, 0);
  });

  describe('a Python runner that is not the command’s first word, or a version of python', () => {
    for (const line of [
      'uv run pytest {files}',
      'poetry run pytest {files}',
      'pipenv run pytest {files}',
      'hatch run pytest {files}',
      'py -m pytest {files}',
      'PYTHONPATH=. pytest {files}',
      'python3.12 -m pytest {files}',
      'python3.12 run_tests.py {files}',
    ]) {
      it(`names only tests/add.py when the command is ${line}`, () => {
        assert.deepEqual(
          [...namedTestFiles(one, files, false, line)],
          [['only', ['tests/add.py']]],
        );
      });
    }

    it('gives no language to a command that names python only in a folder of an argument: tests/run.sh is named', () => {
      assert.deepEqual(
        [...namedTestFiles(one, files, false, 'npm test -- --dir packages/python-sdk {files}')],
        [['only', ['tests/run.sh', 'tests/add.py']]],
      );
    });

    it('gives no language to a line that joins commands, though one of them is pytest', () => {
      assert.deepEqual(
        [...namedTestFiles(one, files, false, 'cd tests; pytest {files}')],
        [['only', ['tests/run.sh', 'tests/add.py']]],
      );
    });
  });
});
