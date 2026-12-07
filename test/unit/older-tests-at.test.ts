// The older test files of a repository at a commit, read from git (#1612): which files git is asked
// for, and what the reader says when git or the test map cannot answer.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { olderTestsReader } from '../../src/brewers/older-tests-at.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import type { TestMapModule } from '../../src/schemas/test-map.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';

const web: TestMapModule = {
  name: 'web',
  code: ['web/src/**'],
  tests: { paths: ['web/test/**'] },
  testReport: { format: 'junit', path: 'web/test-results.xml' },
  coverage: 'none',
};
const map: MapRead = {
  kind: 'map',
  map: {
    derivedFrom: { globs: ['web/package.json'], paths: ['web/package.json'] },
    modules: [web],
  },
};

const base = 'b'.repeat(40);
const blobOf = (digit: string) => digit.repeat(40);

/** The files of the commit: path, blob id and text. */
const files = [
  { path: 'web/src/api.ts', blob: blobOf('1'), text: "import './cli.ts';\n" },
  {
    path: 'web/test/api.test.ts',
    blob: blobOf('2'),
    text: "import { api } from '../src/api.ts';\n",
  },
  {
    path: 'web/test/cli.test.ts',
    blob: blobOf('3'),
    text: "import { cli } from '../src/cli.ts';\n",
  },
  { path: 'web/test/binary.test.ts', blob: blobOf('4'), text: "import '../src/api.ts'; �\n" },
];

const ok = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });
const failed: GitResult = { code: 128, stdout: '', stderr: 'fatal: bad object' };

/** The listing `git ls-tree -r -z` prints, and what `git cat-file --batch` prints for `asked`. */
const listing = files.map(({ blob, path }) => `100644 blob ${blob}\t${path}\0`).join('');
const printed = (asked: string): string =>
  asked
    .split('\n')
    .filter((id) => id !== '')
    .map((id) => {
      const text = files.find(({ blob }) => blob === id)?.text ?? '';
      return `${id} blob ${Buffer.byteLength(text)}\n${text}\n`;
    })
    .join('');

const reading = (answers: { listed?: GitResult; batch?: GitResult; read?: MapRead } = {}) => {
  const calls: { args: readonly string[]; stdin: string | undefined; cwd: string }[] = [];
  const git: Git = async (cwd, args, options) => {
    calls.push({ args, stdin: options?.stdin, cwd });
    if (args[0] === 'ls-tree') return answers.listed ?? ok(listing);
    return answers.batch ?? ok(printed(options?.stdin ?? ''));
  };
  const read = answers.read ?? map;
  const reader = olderTestsReader({
    git,
    clone: (repo) => `/clones/${repo}`,
    testMap: async () => read,
    platform: 'linux',
  });
  return { calls, reader };
};

describe('olderTestsReader: the base’s test files a change reaches, read from git', () => {
  it('lists the test files that import a touched file, reading only the files of a test area', async () => {
    const { calls, reader } = reading();
    assert.deepEqual(await reader('acme/api', base, ['web/src/api.ts']), ['web/test/api.test.ts']);
    assert.deepEqual(
      calls.map(({ args, cwd }) => [cwd, ...args]),
      [
        ['/clones/acme/api', 'ls-tree', '-r', '-z', '--full-tree', base],
        ['/clones/acme/api', 'cat-file', '--batch'],
      ],
    );
    // The code file's blob is never asked for.
    assert.equal(calls[1]?.stdin, `${blobOf('2')}\n${blobOf('3')}\n${blobOf('4')}\n`);
  });

  it('skips a test file that is not UTF-8 text, and lists the others', async () => {
    const { reader } = reading();
    // The binary file imports the touched file too, and is not listed.
    assert.deepEqual(await reader('acme/api', base, ['web/src/api.ts', 'web/src/cli.ts']), [
      'web/test/api.test.ts',
      'web/test/cli.test.ts',
    ]);
  });

  it('lists nothing, and asks git for nothing, where the repository has no test map', async () => {
    const { calls, reader } = reading({ read: { kind: 'none' } });
    assert.deepEqual(await reader('acme/api', base, ['web/src/api.ts']), []);
    assert.deepEqual(calls, []);
  });

  it('lists nothing when git cannot list the files', async () => {
    const { reader } = reading({ listed: failed });
    assert.deepEqual(await reader('acme/api', base, ['web/src/api.ts']), []);
  });

  it('lists nothing when git cannot print the files', async () => {
    const { reader } = reading({ batch: failed });
    assert.deepEqual(await reader('acme/api', base, ['web/src/api.ts']), []);
  });

  it('lists nothing when git prints something other than the files asked for', async () => {
    const { reader } = reading({ batch: ok('no such blob\n') });
    assert.deepEqual(await reader('acme/api', base, ['web/src/api.ts']), []);
  });
});
