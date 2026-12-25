// readDiff with more paths than one command line holds, on a fake git.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readDiff } from '../../src/checks/step-commits.ts';
import type { GitResult } from '../../src/workspace/git.ts';
import { failed, fakeGit, ok } from '../helpers/attempt-worktrees.ts';
import { narrowedDiff } from '../helpers/capped-git.ts';

const range = { from: 'a'.repeat(40), to: 'b'.repeat(40) };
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

describe('readDiff: more paths than one command line holds', () => {
  it('names them over several calls, each short enough, and joins the files read', async () => {
    const { git, calls } = fakeGit((_cwd, args) => ok(narrowedDiff(args, parts)));
    const read = await readDiff(git, '/clone', range, { paths });
    assert.deepEqual(
      'files' in read && read.files.map(({ newPath }) => newPath),
      paths,
      JSON.stringify(read).slice(0, 200),
    );
    assert.ok(calls.length > 1);
    for (const [, ...args] of calls) assert.ok(`git ${args.join(' ')}`.length < 32_767);
    assert.deepEqual(
      calls.flatMap(([, ...args]) => args.slice(args.indexOf('--') + 1)),
      paths.map((path) => `:(literal)${path}`),
    );
  });

  it('gives why a later call failed, and no files of the calls before it', async () => {
    const answers: GitResult[] = [ok(parts[paths[0] ?? '']), failed('fatal: bad object\n')];
    const { git } = fakeGit(() => answers.shift());
    assert.deepEqual(await readDiff(git, '/clone', range, { paths }), {
      error: 'fatal: bad object',
    });
  });
});
