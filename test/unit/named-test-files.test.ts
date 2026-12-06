// The test files the red proof's files-only run names (ADR 0512): a file whose name marks a test,
// in a module's test area, that is no kind's, grouped by module.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { namesTestFile } from '../../src/checks/gravity.ts';
import { namedTestFiles } from '../../src/checks/test-kinds.ts';
import type { EffectiveModule } from '../../src/checks/test-map.ts';

describe('namesTestFile (ADR 0512)', () => {
  it('takes test or spec between separators, and a Test or Spec suffix before the extension', () => {
    for (const path of [
      'test/a.test.mjs',
      'test/tests.py',
      'test/test_add.py',
      'pkg/add_test.go',
      'api/test/b.spec.ts',
      'src/Calc.Tests/CalculatorTests.cs',
      'src/FooTest.java',
      'src/ServiceSpec.scala',
      'test/a-tests.js',
      'pkg/a_test',
      'spec',
    ]) {
      assert.equal(namesTestFile(path), true, path);
    }
  });

  it('leaves out a data file whose name holds test or spec, which a runner reports as a load failure', () => {
    for (const path of [
      'test/fixtures/order.test.json',
      'test/fixtures/order.test.jsonc',
      'test/fixtures/openapi.spec.yaml',
      'test/fixtures/openapi.spec.yml',
      'test/fixtures/a.test.toml',
      'test/fixtures/a.test.xml',
      'test/fixtures/a.test.csv',
      'test/fixtures/a.test.txt',
      'test/fixtures/a.test.md',
      'test/a.test.ts.snap',
      'test/a.test.ts.snapshot',
      'test/fixtures/ORDER.TEST.JSON',
    ]) {
      assert.equal(namesTestFile(path), false, path);
    }
  });

  it('leaves out a fixture or a helper, though its folder or part of its name looks like a test', () => {
    for (const path of [
      'test/helpers/build.mjs',
      'test/fixtures/ServiceTest.cs.snap',
      'test/latest.js',
      'test/contest.ts',
      'test/Contest.cs',
      'test/a.testing.js',
      'test/inspect.ts',
      'tests/helper.ts',
    ]) {
      assert.equal(namesTestFile(path), false, path);
    }
  });

  it('reads the name of the file, never its folder', () => {
    assert.equal(namesTestFile('a.test.d/build.mjs'), false);
    assert.equal(namesTestFile('build/a.test.mjs'), true);
  });
});

const module = (name: string, folder: string, kinds?: EffectiveModule['module']['kinds']) =>
  ({
    module: {
      name,
      code: [`${folder}/src/**`],
      tests: { paths: [`${folder}/test/**`] },
      testReport: { format: 'tap', path: `${folder}/out.tap` },
      coverage: 'none',
      ...(kinds === undefined ? {} : { kinds }),
    },
    added: false,
  }) satisfies EffectiveModule;

describe('namedTestFiles (ADR 0512)', () => {
  const modules = [
    module('web', 'web', [
      {
        kind: 'integration',
        paths: ['web/test/integration/**'],
        coverage: { format: 'lcov', path: 'web/int.info' },
      },
    ]),
    module('api', 'api'),
  ];

  it("groups the files by the module whose test area holds them, in the diff's order", () => {
    const named = namedTestFiles(
      modules,
      ['api/test/b.test.mjs', 'web/test/a.test.mjs', 'api/test/c.spec.mjs'],
      false,
    );
    assert.deepEqual(
      [...named],
      [
        ['api', ['api/test/b.test.mjs', 'api/test/c.spec.mjs']],
        ['web', ['web/test/a.test.mjs']],
      ],
    );
  });

  it('leaves out a file of code, a helper, a file of no module, and a kind’s test file', () => {
    const named = namedTestFiles(
      modules,
      [
        'web/src/a.test.mjs',
        'web/test/helper.mjs',
        'other/a.test.mjs',
        'web/test/integration/b.test.mjs',
        'web/test/c.test.mjs',
      ],
      false,
    );
    assert.deepEqual([...named], [['web', ['web/test/c.test.mjs']]]);
  });

  it('names no file for a step that changed none a run could name', () => {
    assert.equal(namedTestFiles(modules, ['web/test/helper.mjs'], false).size, 0);
  });
});

// A repository whose runner finds tests by folder: a name holds no mark (ADR 1345).
const folderModule = (
  name: string,
  tests: EffectiveModule['module']['tests'],
  kinds?: EffectiveModule['module']['kinds'],
) =>
  ({
    module: {
      name,
      code: ['src/**'],
      tests,
      testReport: { format: 'tap', path: `${name}/out.tap` },
      coverage: 'none',
      ...(kinds === undefined ? {} : { kinds }),
    },
    added: false,
  }) satisfies EffectiveModule;

describe('namedTestFiles: a test area marks a test file by its folder (ADR 1345)', () => {
  const py = [folderModule('py', { paths: ['tests/**'] })];
  const js = [folderModule('js', { paths: ['__tests__/**'] })];
  /** The modules whose test area holds `path`. */
  const areaOf = (path: string) => (path.startsWith('tests') ? py : js);

  it('names a file of a test area whose name marks no test: tests/add.py', () => {
    assert.deepEqual([...namedTestFiles(py, ['tests/add.py'], false)], [['py', ['tests/add.py']]]);
  });

  it('names a file of a test area whose name marks no test: __tests__/add.js', () => {
    assert.deepEqual(
      [...namedTestFiles(js, ['__tests__/add.js'], false)],
      [['js', ['__tests__/add.js']]],
    );
  });

  it('names a file in a folder below the test area', () => {
    assert.deepEqual(
      [...namedTestFiles(js, ['__tests__/math/add.js'], false)],
      [['js', ['__tests__/math/add.js']]],
    );
  });

  it('names a file of a test project, which is every file in its folder', () => {
    const project = [folderModule('svc', { projects: [{ path: 'tests/unit' }] })];
    assert.deepEqual(
      [...namedTestFiles(project, ['tests/unit/add.py'], false)],
      [['svc', ['tests/unit/add.py']]],
    );
  });

  it('names a file of the test area in either case where the file system does not tell case apart', () => {
    assert.deepEqual([...namedTestFiles(py, ['Tests/Add.py'], true)], [['py', ['Tests/Add.py']]]);
  });

  it('groups the files of test areas by module, the folder-marked and the name-marked together, in the diff order', () => {
    const named = namedTestFiles(
      [...py, ...js],
      ['__tests__/add.js', 'tests/test_add.py', 'tests/sub.py'],
      false,
    );
    assert.deepEqual(
      [...named],
      [
        ['js', ['__tests__/add.js']],
        ['py', ['tests/test_add.py', 'tests/sub.py']],
      ],
    );
  });

  describe('a file of code of another language than the module’s (ADR 1487)', () => {
    // The module's own language is the extension of a test glob: `tests/**/*.py`.
    const python = [folderModule('py', { paths: ['tests/**', 'tests/**/*.py'] })];

    it('names only tests/add.py when tests/run.sh sits beside it in a Python module', () => {
      assert.deepEqual(
        [...namedTestFiles(python, ['tests/run.sh', 'tests/add.py'], false)],
        [['py', ['tests/add.py']]],
      );
    });

    it('leaves out a C fixture of a Python module: tests/x.h', () => {
      assert.equal(namedTestFiles(python, ['tests/x.h'], false).size, 0);
    });

    it('leaves out a file of another language in a folder below the test area', () => {
      assert.equal(namedTestFiles(python, ['tests/tools/build.sh'], false).size, 0);
    });

    it('names the files of every language the test globs name', () => {
      const both = [
        folderModule('mixed', { paths: ['tests/**', 'tests/**/*.py', 'tests/**/*.rb'] }),
      ];
      assert.deepEqual(
        [...namedTestFiles(both, ['tests/run.sh', 'tests/add.py', 'tests/add.rb'], false)],
        [['mixed', ['tests/add.py', 'tests/add.rb']]],
      );
    });

    it('names a file of the module’s language in either case where the file system does not tell case apart', () => {
      assert.deepEqual(
        [...namedTestFiles(python, ['tests/run.sh', 'Tests/Add.PY'], true)],
        [['py', ['Tests/Add.PY']]],
      );
    });

    it('reads the language of a test glob written in upper case: tests/**/*.PY names tests/add.py', () => {
      const upper = [folderModule('py', { paths: ['tests/**', 'tests/**/*.PY'] })];
      assert.deepEqual(
        [...namedTestFiles(upper, ['tests/run.sh', 'tests/add.py'], false)],
        [['py', ['tests/add.py']]],
      );
    });

    it('names a file whose name marks a test whatever its language, as before: regression test', () => {
      assert.deepEqual(
        [...namedTestFiles(python, ['tests/test_run.sh'], false)],
        [['py', ['tests/test_run.sh']]],
      );
    });

    it('names a file of the module’s language beside a file of another module’s language: regression test', () => {
      assert.deepEqual(
        [...namedTestFiles([...python, ...js], ['__tests__/add.js', 'tests/add.py'], false)],
        [
          ['js', ['__tests__/add.js']],
          ['py', ['tests/add.py']],
        ],
      );
    });
  });

  describe('the language of the testFiles command’s runner (ADR 1507)', () => {
    const tests = [folderModule('only', { paths: ['tests/**'] })];

    it('names __tests__/add.js of a JavaScript module beside a Python module, when testFiles is a wrapper that runs python', () => {
      assert.deepEqual(
        [
          ...namedTestFiles(
            [...py, ...js],
            ['__tests__/add.js'],
            false,
            'python tools/run_tests.py {files}',
          ),
        ],
        [['js', ['__tests__/add.js']]],
      );
    });

    it('names tests/add.py of the Python module of the same two-module map, under the wrapper: regression test', () => {
      assert.deepEqual(
        [
          ...namedTestFiles(
            [...py, ...js],
            ['tests/add.py'],
            false,
            'python tools/run_tests.py {files}',
          ),
        ],
        [['py', ['tests/add.py']]],
      );
    });

    it('names __tests__/add.js when the other module’s test globs are Python and the command runs python', () => {
      const python = [folderModule('py', { paths: ['tests/**', 'tests/**/*.py'] })];
      assert.deepEqual(
        [
          ...namedTestFiles(
            [...python, ...js],
            ['__tests__/add.js', 'tests/run.sh', 'tests/add.py'],
            false,
            'python tools/run_tests.py {files}',
          ),
        ],
        [
          ['js', ['__tests__/add.js']],
          ['py', ['tests/add.py']],
        ],
      );
    });

    it('gives no language for a python-sdk folder in an argument: tests/add.js is named', () => {
      assert.deepEqual(
        [
          ...namedTestFiles(
            tests,
            ['tests/add.js'],
            false,
            'npm test -- --dir packages/python-sdk {files}',
          ),
        ],
        [['only', ['tests/add.js']]],
      );
    });

    it('gives no language for a python word in a script name of an argument: tests/add.js is named', () => {
      assert.deepEqual(
        [...namedTestFiles(tests, ['tests/add.js'], false, 'npm run python-tests -- {files}')],
        [['only', ['tests/add.js']]],
      );
    });

    it('gives no language for a wrapper program whose name starts with python: tests/add.js is named', () => {
      assert.deepEqual(
        [...namedTestFiles(tests, ['tests/add.js'], false, './tools/python-runner.sh {files}')],
        [['only', ['tests/add.js']]],
      );
    });

    it('gives no language for a bare program whose name starts with python: tests/add.js is named', () => {
      assert.deepEqual(
        [...namedTestFiles(tests, ['tests/add.js'], false, 'python-runner.sh {files}')],
        [['only', ['tests/add.js']]],
      );
    });

    it('names only tests/add.py of a one-module map whose command is pytest: regression test', () => {
      assert.deepEqual(
        [
          ...namedTestFiles(
            tests,
            ['tests/run.sh', 'tests/x.h', 'tests/add.py'],
            false,
            'pytest {files}',
          ),
        ],
        [['only', ['tests/add.py']]],
      );
    });

    it('names only tests/add.py of a one-module map whose command is python -m pytest: regression test', () => {
      assert.deepEqual(
        [
          ...namedTestFiles(
            tests,
            ['tests/run.sh', 'tests/add.py'],
            false,
            'python -m pytest {files}',
          ),
        ],
        [['only', ['tests/add.py']]],
      );
    });

    it('names only tests/add.py of a one-module map whose command is python3 run_tests.py: regression test', () => {
      assert.deepEqual(
        [
          ...namedTestFiles(
            tests,
            ['tests/run.sh', 'tests/add.py'],
            false,
            'python3 run_tests.py {files}',
          ),
        ],
        [['only', ['tests/add.py']]],
      );
    });

    // The program is read as foedrum init and doctor read it: its file name, in lower case, without
    // its folder or a `.exe`, `.cmd` or `.bat`.
    describe('a runner written with a folder, a Windows extension or capitals', () => {
      const files = ['tests/run.sh', 'tests/add.py'];

      it('names only tests/add.py when the command is .venv/bin/pytest: regression test', () => {
        assert.deepEqual(
          [...namedTestFiles(tests, files, false, '.venv/bin/pytest {files}')],
          [['only', ['tests/add.py']]],
        );
      });

      it('names only tests/add.py when the command is python.exe -m pytest: regression test', () => {
        assert.deepEqual(
          [...namedTestFiles(tests, files, false, 'python.exe -m pytest {files}')],
          [['only', ['tests/add.py']]],
        );
      });

      it('names only tests/add.py when the program is C:\\Python312\\python.exe: regression test', () => {
        assert.deepEqual(
          [...namedTestFiles(tests, files, false, 'C:\\Python312\\python.exe -m pytest {files}')],
          [['only', ['tests/add.py']]],
        );
      });

      it('names only tests/add.py when the program is PYTEST.cmd', () => {
        assert.deepEqual(
          [...namedTestFiles(tests, files, false, 'PYTEST.cmd {files}')],
          [['only', ['tests/add.py']]],
        );
      });

      it('names only tests/add.py when the program is a quoted Python.EXE in a folder with a space', () => {
        assert.deepEqual(
          [
            ...namedTestFiles(
              tests,
              files,
              false,
              '"C:\\Program Files\\Python312\\Python.EXE" tools/run_tests.py {files}',
            ),
          ],
          [['only', ['tests/add.py']]],
        );
      });
    });
  });

  it('leaves out a helper of the test area: regression test', () => {
    for (const path of [
      'tests/helper.py',
      'tests/helpers.py',
      'tests/conftest.py',
      'tests/__init__.py',
      'tests/helpers/build.py',
      '__tests__/helpers/build.js',
    ]) {
      assert.equal(namedTestFiles(areaOf(path), [path], false).size, 0, path);
    }
  });

  it('leaves out a fixture or a mock of the test area: regression test', () => {
    for (const path of [
      'tests/fixtures/sample.py',
      '__tests__/fixtures/sample.js',
      '__tests__/__fixtures__/sample.js',
      '__tests__/__mocks__/fs.js',
    ]) {
      assert.equal(namedTestFiles(areaOf(path), [path], false).size, 0, path);
    }
  });

  it('leaves out a data file of the test area: regression test', () => {
    for (const path of [
      'tests/data.json',
      'tests/expected.yaml',
      'tests/notes.md',
      '__tests__/__snapshots__/add.js.snap',
    ]) {
      assert.equal(namedTestFiles(areaOf(path), [path], false).size, 0, path);
    }
  });

  it('leaves out a file of code, and a file of no module, whose name marks no test: regression test', () => {
    assert.equal(namedTestFiles(py, ['src/add.py', 'other/add.py'], false).size, 0);
  });

  it('leaves out a test file of a kind, whose name marks no test: regression test', () => {
    const kind = [
      folderModule('web', { paths: ['web/test/**'] }, [
        {
          kind: 'integration',
          paths: ['web/test/integration/**'],
          coverage: { format: 'lcov', path: 'web/int.info' },
        },
      ]),
    ];
    assert.equal(namedTestFiles(kind, ['web/test/integration/add.mjs'], false).size, 0);
  });

  it('leaves out a file of an inline module, which has no test area: regression test', () => {
    const inline = [folderModule('lib', { inline: true })];
    assert.equal(namedTestFiles(inline, ['src/add.rs', 'tests/add.rs'], false).size, 0);
  });
});
