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

/** A diff call's arguments from the first commit it names on. */
const rangeOf = (args: readonly string[]): readonly string[] =>
  args.slice(args.findIndex((arg) => /^[0-9a-f]{40}$/.test(arg)));

describe('withMergeAdditions', () => {
  it("adds each merge's lines of the test files, read from the stretch before it", async () => {
    const { git, calls } = fakeGit((_cwd, args) => {
      // The first merge brought two lines into one file: each stays a line of its own.
      const tests = args.includes(sha('c'))
        ? 'diff --git a/tests/test_a.py b/tests/test_a.py\n--- a/tests/test_a.py\n+++ b/tests/test_a.py\n@@ -0,0 +1,2 @@\n+first\n+also first\n'
        : added('tests/test_a.py', 'second');
      return ok(`${added('src/a.py', 'source')}${tests}`);
    });
    assert.deepStrictEqual(await read(git), { texts: ['before', 'first\nalso first', 'second'] });
    assert.deepStrictEqual(
      calls.map(([, ...args]) => rangeOf(args)),
      [
        [sha('b'), sha('c'), '--'],
        [sha('d'), sha('e'), '--'],
      ],
    );
  });

  it('reads the test files alone of a merge it cannot read whole', async () => {
    const { git, calls } = fakeGit((_cwd, args) => {
      if (args[0] === 'ls-tree') return ok('src/a.py\0tests/test_a.py\0');
      return args.at(-1) === '--'
        ? failed('fatal: too large\n')
        : ok(added('tests/test_a.py', 'brought'));
    });
    assert.deepStrictEqual(await read(git), { texts: ['before', 'brought', 'brought'] });
    assert.deepStrictEqual(rangeOf(calls[2]?.slice(1) ?? []), [
      sha('b'),
      sha('c'),
      '--',
      ':(literal)tests/test_a.py',
    ]);
  });

  it('says why the files of a merge it cannot read whole cannot be listed', async () => {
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
