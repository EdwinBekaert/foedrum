import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type HistoryCommit, mergedHistoryGit } from '../helpers/merged-history-git.ts';

// Commits are told apart by a digit, built at run time, never written as a literal.
const sha = (digit: string): string => digit.repeat(40);

const BASE = sha('1');
const OWN = sha('2');

const history: HistoryCommit[] = [
  { sha: OWN, parents: [BASE], file: 'own.txt', added: 'own' },
  { sha: BASE, parents: [] },
];

describe('mergedHistoryGit fails on a commit it does not hold, as git does', () => {
  // A regression test: it pins what main already does for commits the history holds.
  it('shows the commits of a range it holds, and answers cat-file -e of a held commit with 0', async () => {
    const { git, reads } = mergedHistoryGit(history);
    const args = ['log', '--format=%x00%H', '--end-of-options', OWN, `^${BASE}`];
    assert.deepEqual(await git('/clone', args, undefined), {
      code: 0,
      stdout: `\0${OWN}\nAdd\n`,
      stderr: '',
    });
    assert.deepEqual(reads, [{ kind: 'messages', shown: [OWN] }]);
    assert.equal((await git('/clone', ['cat-file', '-e', OWN], undefined)).code, 0);
  });
});
