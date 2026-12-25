// readColouredDiff limited to the files a caller names, on a fake git.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readColouredDiff } from '../../src/checks/step-commits.ts';
import { parseDiff } from '../../src/formats/unified-diff.ts';
import { failed, fakeGit, ok } from '../helpers/attempt-worktrees.ts';
import { narrowedDiff } from '../helpers/capped-git.ts';

const range = { from: 'a'.repeat(40), to: 'b'.repeat(40) };
const signal = new AbortController().signal;
/** 400 paths of 100 characters: more than Windows' command line of 32,767 holds. */
const paths = Array.from(
  { length: 400 },
  (_, index) => `docs/${String(index).padStart(3, '0')}-${'x'.repeat(88)}.md`,
);
const parts = Object.fromEntries(
  paths.map((path) => [
    path,
    `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -0,0 +1 @@\n+one\n`,
  ]),
);
/** What git answers: the files a call names after `--`, and every file for one that names none. */
const diffFor = (args: readonly string[]): string =>
  args.includes('--') ? narrowedDiff(args, parts) : Object.values(parts).join('');

describe('readColouredDiff, limited to the files it is given', () => {
  it('names them after the range, none of them as pathspec magic', async () => {
    const { git, calls } = fakeGit(() => ok('the coloured diff\n'));
    const read = await readColouredDiff(git, '/clone', range, signal, ['src/a.mjs', ':!b.mjs']);
    assert.deepStrictEqual(read, { text: 'the coloured diff\n' });
    assert.equal(calls.length, 1);
    const [[, ...args] = []] = calls;
    assert.deepStrictEqual(args.slice(args.indexOf(range.to)), [
      range.to,
      '--',
      ':(literal)src/a.mjs',
      ':(literal):!b.mjs',
    ]);
    assert.ok(args.includes('--color=always'), args.join(' '));
    assert.ok(args.includes(range.from), args.join(' '));
  });

  it('reads more files than one command line holds, each command short enough', async () => {
    const { git, calls } = fakeGit((_cwd, args) => ok(diffFor(args)));
    const read = await readColouredDiff(git, '/clone', range, signal, paths);
    assert.ok('text' in read, JSON.stringify(read));
    assert.deepStrictEqual(
      parseDiff(read.text).map(({ newPath }) => newPath),
      paths,
    );
    for (const [, ...args] of calls) assert.ok(`git ${args.join(' ')}`.length < 32_767);
  });

  it('gives why git could not read a later part of them, and no text of the parts before', async () => {
    const last = `:(literal)${paths.at(-1)}`;
    const { git } = fakeGit((_cwd, args) =>
      !args.includes('--') || args.includes(last)
        ? failed('fatal: bad object\n')
        : ok(diffFor(args)),
    );
    assert.deepStrictEqual(await readColouredDiff(git, '/clone', range, signal, paths), {
      error: 'fatal: bad object',
    });
  });
});
