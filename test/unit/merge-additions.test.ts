// withMergeAdditions on a fake git: which change of each merge it reads, and what it says when git
// cannot.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withMergeAdditions } from '../../src/checks/step-commits.ts';
import { failed, fakeGit, ok } from '../helpers/attempt-worktrees.ts';

const sha = (letter: string): string => letter.repeat(40);
/** An attempt's commits between two merges of its base, `c` and `e`. */
const stretches = [
  { from: sha('a'), to: sha('b') },
  { from: sha('c'), to: sha('d') },
  { from: sha('e'), to: sha('f') },
];
const signal = new AbortController().signal;
const isTest = (path: string): boolean => path.startsWith('tests/');
const added = (path: string, line: string): string =>
  `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -0,0 +1 @@\n+${line}\n`;
const read = (git: ReturnType<typeof fakeGit>['git']) =>
  withMergeAdditions(git, '/clone', ['before'], stretches, isTest, signal);

describe('withMergeAdditions', () => {
  it("adds each merge's lines of the test files, read from the stretch before it", async () => {
    const { git, calls } = fakeGit((_cwd, args) => {
      if (args[0] === 'ls-tree') return ok('src/a.py\0tests/test_a.py\0');
      return ok(added('tests/test_a.py', args.includes(sha('c')) ? 'first' : 'second'));
    });
    assert.deepStrictEqual(await read(git), { texts: ['before', 'first', 'second'] });
    const diffs = calls.filter((call) => call.includes('diff'));
    assert.deepStrictEqual(
      diffs.map((call) => call.slice(call.indexOf(sha('b')) === -1 ? -4 : call.indexOf(sha('b')))),
      [
        [sha('b'), sha('c'), '--', ':(literal)tests/test_a.py'],
        [sha('d'), sha('e'), '--', ':(literal)tests/test_a.py'],
      ],
    );
  });

  it("says why the merge's files cannot be listed", async () => {
    const { git } = fakeGit(() => failed('fatal: bad tree\n'));
    assert.deepStrictEqual(await read(git), {
      why: `the files at ${sha('c')} cannot be read: fatal: bad tree`,
    });
  });

  it("says why the merge's change cannot be read", async () => {
    const { git } = fakeGit((_cwd, args) =>
      args[0] === 'ls-tree' ? ok('tests/test_a.py\0') : failed('fatal: bad object\n'),
    );
    assert.deepStrictEqual(await read(git), {
      why: `the merge at ${sha('c')} cannot be read: fatal: bad object`,
    });
  });
});
