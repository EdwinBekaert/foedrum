import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { commitGraphGit, type GraphCommit } from '../helpers/commit-graph-git.ts';

// Commits are told apart by a letter, built at run time, never written as a literal.
const sha = (letter: string): string => letter.repeat(40);

const graph = new Map<string, GraphCommit>([
  [sha('a'), { parents: [], subject: 'Start', diff: '' }],
  [sha('b'), { parents: [sha('a')], subject: 'Add the wait', diff: '' }],
]);

describe('commitGraphGit answers merge-base as git does', () => {
  // A regression test: it pins what main already does for commits the graph holds.
  it('answers 0 for an ancestor and 1 for a commit off the line', async () => {
    const git = commitGraphGit(graph);
    const ask = (one: string, other: string) =>
      git('/clone', ['merge-base', '--is-ancestor', one, other]);
    assert.equal((await ask(sha('a'), sha('b'))).code, 0);
    assert.equal((await ask(sha('b'), sha('a'))).code, 1);
  });
});
