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
  it('refuses a commit the graph does not hold as not a valid commit name', async () => {
    const git = commitGraphGit(graph);
    const missing = sha('c');
    for (const args of [
      ['merge-base', '--is-ancestor', missing, sha('b')],
      ['merge-base', '--is-ancestor', sha('a'), missing],
    ]) {
      assert.deepEqual(await git('/clone', args), {
        code: 128,
        stdout: '',
        stderr: `fatal: Not a valid commit name ${missing}\n`,
      });
    }
  });

  it('answers a merge-base asked with one revision with its usage and code 129', async () => {
    const result = await commitGraphGit(graph)('/clone', ['merge-base', '--is-ancestor', sha('a')]);
    assert.equal(result.code, 129);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^usage: git merge-base \[-a \| --all\] <commit> <commit>\.\.\.$/m);
  });

  // A regression test: it pins what main already does for commits the graph holds.
  it('answers 0 for an ancestor and 1 for a commit off the line', async () => {
    const git = commitGraphGit(graph);
    const ask = (one: string, other: string) =>
      git('/clone', ['merge-base', '--is-ancestor', one, other]);
    assert.equal((await ask(sha('a'), sha('b'))).code, 0);
    assert.equal((await ask(sha('b'), sha('a'))).code, 1);
  });
});

describe('commitGraphGit refuses a revision the graph does not hold as git does', () => {
  const missing = sha('c');
  const refused = (message: string) => ({ code: 128, stdout: '', stderr: `fatal: ${message}\n` });
  const notAPath =
    "unknown revision or path not in the working tree.\nUse '--' to separate paths from revisions, like this:\n'git <command> [<revision>...] -- [<file>...]'";

  for (const args of [
    ['log', '--format=%H', missing],
    ['log', sha('b'), `^${missing}`],
    ['rev-list', '--first-parent', missing],
    ['show', '--format=%s', missing],
    ['diff-tree', '-p', missing],
    ['diff', missing, sha('b')],
    ['diff', '--name-only', '-z', sha('a'), missing],
  ]) {
    it(`${args.join(' ')}: a full sha is a bad object`, async () => {
      assert.deepEqual(
        await commitGraphGit(graph)('/clone', args),
        refused(`bad object ${missing}`),
      );
    });
  }

  for (const verb of ['log', 'rev-list']) {
    it(`${verb}: a range with a missing end, either one, is invalid`, async () => {
      for (const range of [`${missing}..${sha('b')}`, `${sha('a')}..${missing}`]) {
        assert.deepEqual(
          await commitGraphGit(graph)('/clone', [verb, range]),
          refused(`Invalid revision range ${range}`),
        );
      }
    });
  }

  it('diff: the parent of a missing commit, and of one with none, may be a path unless -- follows', async () => {
    const git = commitGraphGit(graph);
    for (const parent of [`${missing}^`, `${sha('a')}^`]) {
      const args = ['diff', parent, sha('b')];
      assert.deepEqual(
        await git('/clone', args),
        refused(`ambiguous argument '${parent}': ${notAPath}`),
      );
      assert.deepEqual(await git('/clone', [...args, '--']), refused(`bad revision '${parent}'`));
    }
  });
});
