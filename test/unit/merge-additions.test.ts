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

  it("hands the signal to the first read of each merge's change, which a stop ends", async () => {
    const { git, options } = fakeGit(() => ok(added('tests/test_a.py', 'brought')));
    await read(git);
    assert.deepEqual(
      options.map((given) => given?.signal === signal),
      [true, true],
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

describe('withMergeAdditions, of the files whose text was read', () => {
  const edited = (path: string, from: string, to: string): string =>
    `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-${from}\n+${to}\n`;
  const readHeld = (git: ReturnType<typeof fakeGit>['git'], held: readonly string[]) =>
    withMergeAdditions(git, '/clone', ['before'], stretches, isTest, signal, new Set(held));

  it('gives the lines a merge removed from a test file among them, and no others', async () => {
    const { git } = fakeGit((_cwd, args) =>
      ok(
        args.includes(sha('c'))
          ? [
              edited('tests/test_a.py', 'old', 'new'),
              edited('src/a.py', 'was', 'is'),
              edited('tests/test_b.py', 'other', 'changed'),
            ].join('')
          : '',
      ),
    );
    assert.deepStrictEqual(await readHeld(git, ['tests/test_a.py', 'src/a.py']), {
      texts: ['before', 'new', 'changed'],
      removed: ['old'],
    });
  });

  it('names a test file the merge deleted when it cannot read the merge whole', async () => {
    const gone = 'tests/test_gone.py';
    const { git, calls } = fakeGit((_cwd, args) => {
      if (args[0] === 'ls-tree') return ok('src/a.py\0');
      if (args.at(-1) === '--') return failed('fatal: too large\n');
      return ok(
        args.includes(sha('c'))
          ? `diff --git a/${gone} b/${gone}\n--- a/${gone}\n+++ /dev/null\n@@ -1 +0,0 @@\n-gone\n`
          : '',
      );
    });
    assert.deepStrictEqual(await readHeld(git, [gone]), { texts: ['before'], removed: ['gone'] });
    assert.equal(calls[2]?.at(-1), `:(literal)${gone}`);
  });

  it('names a test file once that it holds and the merge still lists', async () => {
    const { git, calls } = fakeGit((_cwd, args) => {
      if (args[0] === 'ls-tree') return ok('tests/test_a.py\0');
      return args.at(-1) === '--' ? failed('fatal: too large\n') : ok('');
    });
    await readHeld(git, ['tests/test_a.py']);
    const second = calls[2]?.slice(1) ?? [];
    assert.deepEqual(second.slice(second.indexOf('--') + 1), [':(literal)tests/test_a.py']);
  });

  it('reads no file of a merge it cannot read whole that has no test file', async () => {
    const { git, calls } = fakeGit((_cwd, args) =>
      args[0] === 'ls-tree' ? ok('src/a.py\0') : failed('fatal: too large\n'),
    );
    assert.deepStrictEqual(await read(git), { texts: ['before'] });
    // A read that names no path would read every file again.
    assert.equal(calls.filter((args) => args.includes('diff')).length, 2);
  });
});
