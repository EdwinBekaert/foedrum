// The count of an attempt's commits when git fails while it reads the merges of the batch's base:
// the failure is an answer of the count, never a throw.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { countCommits } from '../../src/workspace/attempt-commits-git.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import { type Graph, graphGit } from '../helpers/attempt-graph-git.ts';
import { baseMerge } from '../helpers/base-merge.ts';

const clone = '/work/acme.api/clone.git';
const branch = 'foedrum/12-1/brew/1';
const START = 'c'.repeat(40);
const BASE = '2'.repeat(40);
const MERGE = '6'.repeat(40);
const graph: Graph = {
  [START]: { parents: [] },
  [BASE]: { parents: [START] },
  [MERGE]: { parents: [START, BASE] },
};

/** The graph's git, except that a call `fails` answers is answered so. */
const failing = (fails: (args: readonly string[]) => GitResult | undefined): Git => {
  const { git } = graphGit(graph, { [`refs/heads/${branch}`]: MERGE });
  return async (cwd, args, options) => fails(args) ?? git(cwd, args, options);
};
const died: GitResult = { code: 128, stdout: '', stderr: 'fatal: bad object\n' };

describe('countCommits when git fails on the merges of the base', () => {
  const recorded = [baseMerge(BASE, MERGE)];

  it('says why when git cannot list the merges after the start', async () => {
    const git = failing((args) => (args[0] === 'rev-list' ? died : undefined));
    assert.deepEqual(await countCommits(git)(clone, branch, START, recorded), {
      kind: 'uncounted',
      reason: 'git rev-list failed: fatal: bad object',
    });
  });

  it('regression test: says why when git fails on any read after the start was found on the branch, never counting what it could not read', async () => {
    // The first call, the start's ancestry, answers; every call after it dies.
    const answered: string[] = [];
    const git = failing((args) => {
      answered.push(args[0] ?? '');
      return answered.length > 1 ? died : undefined;
    });
    const seen = await countCommits(git)(clone, branch, START, recorded);
    assert.equal(seen.kind, 'uncounted');
    assert.match(seen.kind === 'uncounted' ? seen.reason : '', /fatal: bad object/);
    assert.equal(answered[0], 'merge-base');
  });
});
