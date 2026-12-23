// The older test files of a repository, read from git (#1749): a test file too big to print under
// git's output cap is left out and the others are listed; a reason of several lines is one line.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { olderTestsReader } from '../../src/brewers/older-tests-at.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import type { TestMapModule } from '../../src/schemas/test-map.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import { cpuTimeMs } from '../helpers/load.ts';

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

const MIB = 1024 * 1024;
const base = 'b'.repeat(40);
const small = {
  path: 'web/test/api.test.ts',
  blob: '2'.repeat(40),
  text: "import '../src/api.ts';\n",
};
const huge = {
  path: 'web/test/huge.test.ts',
  blob: '3'.repeat(40),
  text: `import '../src/api.ts';\n// ${'x'.repeat(17 * MIB)}\n`,
};

/** A git that lists `stored` with sizes and prints the blobs asked for, killed above the cap. */
const fakeGit =
  (stored: readonly { path: string; blob: string; text: string }[]): Git =>
  async (_cwd, args, options) => {
    const cap = options?.maxOutputBytes ?? 4 * MIB;
    const answer = (stdout: string): GitResult =>
      Buffer.byteLength(stdout) > cap
        ? {
            code: null,
            stdout: '',
            stderr: 'git wrote more than the cap',
            killed: 'too-much-output',
          }
        : { code: 0, stdout, stderr: '' };
    if (args[0] === 'ls-tree') {
      return answer(
        stored
          .map(
            ({ blob, path, text }) =>
              `100644 blob ${blob} ${String(Buffer.byteLength(text)).padStart(7)}\t${path}\0`,
          )
          .join(''),
      );
    }
    const ids = (options?.stdin ?? '').split('\n').filter((id) => id !== '');
    return answer(
      ids
        .map((id) => {
          const text = stored.find(({ blob }) => blob === id)?.text ?? '';
          return `${id} blob ${Buffer.byteLength(text)}\n${text}\n`;
        })
        .join(''),
    );
  };

const readerOf = (stored: Parameters<typeof fakeGit>[0], read: MapRead = map) =>
  olderTestsReader({
    git: fakeGit(stored),
    clone: (repo) => `/clones/${repo}`,
    testMap: async () => read,
    platform: 'linux',
  });

describe('olderTestsReader: a test file too big to print under the cap (#1749)', () => {
  it('leaves it out and lists the other test files that reach the change', async () => {
    const lines = await readerOf([small, huge])('acme/api', base, ['web/src/api.ts']);
    assert.deepEqual(lines, [small.path]);
  });
});

describe('olderTestsReader: a reason of several lines (#1749)', () => {
  /** The answer when the map cannot be read for `reason`. */
  const answerTo = async (reason: string): Promise<string> =>
    (
      await readerOf([small], { kind: 'unreadable', reason })('acme/api', base, ['web/src/api.ts'])
    ).join('\n');

  it('trims each line, and a blank line adds none', async () => {
    assert.equal(
      await answerTo('a  \r\n\r\n \t b'),
      'the list of older test files could not be built: a; b',
    );
  });

  // The timeout only ends a hang.
  it('joins a reason with a long run of blanks in time linear in its length', {
    timeout: 60_000,
  }, async () => {
    const reason = `a${' '.repeat(75_000)}b`;
    const before = cpuTimeMs();
    const answer = await answerTo(reason);
    const used = cpuTimeMs() - before;
    // Not assert.equal: a failure would print the whole run.
    assert.ok(
      answer === `the list of older test files could not be built: ${reason}`,
      answer.slice(0, 80),
    );
    assert.ok(used < 2_000, `used ${Math.round(used)} ms of CPU time`);
  });

  it('is one line in the answer', async () => {
    const lines = await readerOf([small], {
      kind: 'unreadable',
      reason: 'git could not read it\nthe object is corrupt',
    })('acme/api', base, ['web/src/api.ts']);
    assert.deepEqual(lines, [
      'the list of older test files could not be built: git could not read it; the object is corrupt',
    ]);
  });
});
