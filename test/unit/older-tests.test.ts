// The older test files a change reaches (#1612): the paths of the Maltster's map, the relative
// imports of a test file, and the base's test files that a change to those paths reaches, on plain
// data: no git, no repository.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { importedPaths, mapPaths, olderTestsReaching } from '../../src/checks/older-tests.ts';
import type { EffectiveModule } from '../../src/checks/test-map.ts';
import type { TestMapModule } from '../../src/schemas/test-map.ts';

const web: TestMapModule = {
  name: 'web',
  code: ['web/src/**'],
  tests: { paths: ['web/test/**'] },
  testReport: { format: 'junit', path: 'web/test-results.xml' },
  coverage: 'none',
};
const inline: TestMapModule = {
  name: 'lib',
  code: ['lib/**'],
  tests: { inline: true },
  testReport: { format: 'tap', path: 'lib/report.tap' },
  coverage: 'none',
};
const modules: EffectiveModule[] = [web, inline].map((module) => ({ module, added: false }));

describe('mapPaths: the paths of the Maltster’s map', () => {
  it('reads the path of each line with its lines and its reason, under any heading', () => {
    const map = [
      '# Map: the Gauger’s older tests',
      '',
      '## Code',
      '',
      '- web/src/api.ts:40-72 — prints each batch’s line',
      '- web/src/cli.ts — the entry point, a whole file',
      '',
      '## Tests',
      '',
      '- web/test/api.test.ts:3,9-12 — pins the line',
    ].join('\n');
    assert.deepEqual(mapPaths(map), ['web/src/api.ts', 'web/src/cli.ts', 'web/test/api.test.ts']);
  });

  it('reads a line without the list dash, and a path in backticks', () => {
    const map = ['web/src/api.ts:1-2 — one', '- `web/src/cli.ts:5` — two'].join('\n');
    assert.deepEqual(mapPaths(map), ['web/src/api.ts', 'web/src/cli.ts']);
  });

  it('names a path once, in the order the map first names it', () => {
    const map = ['- b/two.ts:1 — x', '- a/one.ts:1 — y', '- b/two.ts:9 — z'].join('\n');
    assert.deepEqual(mapPaths(map), ['b/two.ts', 'a/one.ts']);
  });

  it('names no path for the frontmatter, a heading, prose or the closing word', () => {
    const map = [
      '---',
      '{"status":"done","summary":"Mapped web/src/api.ts — and more","assumptions":[]}',
      '---',
      '',
      '# Map — the order',
      'Places below are grouped by heading — each says why.',
      '',
      'done',
    ].join('\n');
    assert.deepEqual(mapPaths(map), []);
  });

  it('names no path for a plain word before the dash, as in a bullet that opens with a label', () => {
    const map = [
      '- Choice — parse this text, or have the Maltster write a list',
      'Note — the guard stays as it is',
      '- `Security` — what the order lets in',
      '- web/src/api.ts:1 — a real place',
    ].join('\n');
    assert.deepEqual(mapPaths(map), ['web/src/api.ts']);
  });

  it('reads a path that has a dot but no folder, and one with a folder but no dot', () => {
    const map = ['- package.json — the manifest', '- scripts/Makefile — the build'].join('\n');
    assert.deepEqual(mapPaths(map), ['package.json', 'scripts/Makefile']);
  });
});

describe('importedPaths: the repository paths a test file imports', () => {
  it('resolves relative imports against the file’s folder, as written', () => {
    const text = [
      "import assert from 'node:assert/strict';",
      "import { api } from '../src/api.ts';",
      "import { util } from './util.ts';",
      "import { deep } from '../../shared/deep';",
    ].join('\n');
    assert.deepEqual(importedPaths('web/test/unit/api.test.ts', text), [
      'web/test/src/api.ts',
      'web/test/unit/util.ts',
      'web/shared/deep',
    ]);
  });

  it('reads a bare import, a dynamic import and a require', () => {
    const text = [
      "import './setup.ts';",
      "const lazy = await import('../src/lazy.ts');",
      "const old = require('../src/old.js');",
    ].join('\n');
    assert.deepEqual(importedPaths('web/test/a.test.ts', text), [
      'web/test/setup.ts',
      'web/src/lazy.ts',
      'web/src/old.js',
    ]);
  });

  it('names a path once, in the order first imported', () => {
    const text = [
      "import { b } from './b.ts';",
      "import { a } from './a.ts';",
      "import './b.ts';",
    ].join('\n');
    assert.deepEqual(importedPaths('t/x.test.ts', text), ['t/b.ts', 't/a.ts']);
  });

  it('names no path for a package, a node: import or an import above the root', () => {
    const text = [
      "import test from 'node:test';",
      "import chalk from 'chalk';",
      "import { x } from '../../../outside.ts';",
    ].join('\n');
    assert.deepEqual(importedPaths('t/x.test.ts', text), []);
  });
});

describe('olderTestsReaching: the base’s test files a change reaches', () => {
  const testFiles = new Map([
    ['web/test/api.test.ts', "import { api } from '../src/api.ts';\n"],
    ['web/test/extensionless.test.ts', "import { api } from '../src/api';\n"],
    ['web/test/other.test.ts', "import { cli } from '../src/cli.ts';\n"],
    ['web/test/nothing.test.ts', "import test from 'node:test';\n"],
    ['web/src/api.ts', "import { cli } from './cli.ts';\n"],
    ['lib/inline.ts', "import { api } from '../web/src/api.ts';\n"],
  ]);
  const reach = (touched: string[], foldCase = false) =>
    olderTestsReaching(touched, testFiles, modules, { foldCase });

  it('lists the test files that import a touched file, sorted by path', () => {
    assert.deepEqual(reach(['web/src/api.ts']), [
      'web/test/api.test.ts',
      'web/test/extensionless.test.ts',
    ]);
  });

  it('lists a touched file that is itself a test file', () => {
    assert.deepEqual(reach(['web/test/nothing.test.ts']), ['web/test/nothing.test.ts']);
  });

  it('lists the files that reach any of several touched files, each once', () => {
    assert.deepEqual(reach(['web/src/api.ts', 'web/src/cli.ts', 'web/test/api.test.ts']), [
      'web/test/api.test.ts',
      'web/test/extensionless.test.ts',
      'web/test/other.test.ts',
    ]);
  });

  it('never lists a code file that imports a touched file, nor a file of an inline module', () => {
    assert.deepEqual(reach(['web/src/cli.ts']), ['web/test/other.test.ts']);
    assert.deepEqual(reach(['web/src/api.ts']).includes('lib/inline.ts'), false);
  });

  it('lists nothing for no touched path, or for a file no test imports', () => {
    assert.deepEqual(reach([]), []);
    assert.deepEqual(reach(['web/src/unused.ts']), []);
  });

  it('keeps the case of a path where the file system tells case apart', () => {
    assert.deepEqual(reach(['WEB/SRC/API.TS']), []);
  });

  it('reads the test area in either case where the file system does not tell case apart', () => {
    const upper = new Map([['WEB/TEST/API.TEST.TS', "import { api } from '../src/api.ts';\n"]]);
    assert.deepEqual(olderTestsReaching(['WEB/SRC/API.TS'], upper, modules, { foldCase: true }), [
      'WEB/TEST/API.TEST.TS',
    ]);
  });
});
