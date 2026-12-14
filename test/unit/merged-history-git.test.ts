import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type HistoryCommit, mergedHistoryGit } from '../helpers/merged-history-git.ts';

// Commits are told apart by a digit, built at run time, never written as a literal.
const sha = (digit: string): string => digit.repeat(40);

const BASE = sha('1');
const OWN = sha('2');
const MISSING = sha('9');

const history: HistoryCommit[] = [
  { sha: OWN, parents: [BASE], file: 'own.txt', added: 'own' },
  { sha: BASE, parents: [] },
];

/** git's answer to a command naming a full sha the clone does not have. */
const badObject = { code: 128, stdout: '', stderr: `fatal: bad object ${MISSING}\n` };

describe('mergedHistoryGit fails on a commit it does not hold, as git does', () => {
  it('fails a log whose tip it does not hold as a bad object', async () => {
    const { git } = mergedHistoryGit(history);
    const args = ['log', '--format=%x00%H', '--end-of-options', MISSING, `^${BASE}`];
    assert.deepEqual(await git('/clone', args, undefined), badObject);
  });

  it('fails a log that leaves out a commit it does not hold as a bad object', async () => {
    const { git } = mergedHistoryGit(history);
    const args = ['log', '--format=%x00%H', '--end-of-options', OWN, `^${MISSING}`];
    assert.deepEqual(await git('/clone', args, undefined), badObject);
  });

  it('fails a rev-list of a range it does not hold as a bad object', async () => {
    const { git } = mergedHistoryGit(history);
    const args = ['rev-list', '--merges', '--parents', '--end-of-options', MISSING, `^${BASE}`];
    assert.deepEqual(await git('/clone', args, undefined), badObject);
  });

  it('fails a diff against a commit it does not hold as a bad object', async () => {
    const { git } = mergedHistoryGit(history);
    const args = ['diff', '--patch', '--end-of-options', BASE, MISSING];
    assert.deepEqual(await git('/clone', args, undefined), badObject);
  });

  it('answers cat-file -e of a commit it does not hold with code 1 and no output', async () => {
    const { git } = mergedHistoryGit(history);
    assert.deepEqual(await git('/clone', ['cat-file', '-e', MISSING], undefined), {
      code: 1,
      stdout: '',
      stderr: '',
    });
  });

  it('answers a cat-file batch check of a commit it does not hold with 0, as only -e exits 1', async () => {
    const { git } = mergedHistoryGit(history);
    const args = ['cat-file', '--batch-check=%(objectname) %(objecttype)'];
    assert.equal((await git('/clone', args, { stdin: `${MISSING}\n` })).code, 0);
  });

  it('records no read of a range it cannot show', async () => {
    const { git, reads } = mergedHistoryGit(history);
    await git('/clone', ['log', '--format=%x00%H', '--end-of-options', MISSING], undefined);
    assert.deepEqual(reads, []);
  });

  it('answers a command with no --end-of-options as an unexpected call, not as a bad object', async () => {
    const { git } = mergedHistoryGit(history);
    for (const args of [
      ['log', '--format=%x00%H', OWN, `^${BASE}`],
      ['merge-base', '--is-ancestor', BASE, OWN],
    ]) {
      assert.deepEqual(await git('/clone', args, undefined), {
        code: 2,
        stdout: '',
        stderr: 'unexpected call',
      });
    }
  });

  // A regression test: it pins what main already does for commits the history holds.
  it('shows the commits of a range it holds', async () => {
    const { git, reads } = mergedHistoryGit(history);
    const args = ['log', '--format=%x00%H', '--end-of-options', OWN, `^${BASE}`];
    assert.deepEqual(await git('/clone', args, undefined), {
      code: 0,
      stdout: `\0${OWN}\nAdd\n`,
      stderr: '',
    });
    assert.deepEqual(reads, [{ kind: 'messages', shown: [OWN] }]);
  });

  // A regression test: it pins what main already does for commits the history holds.
  it('answers cat-file -e of a commit it holds with 0', async () => {
    const { git } = mergedHistoryGit(history);
    assert.equal((await git('/clone', ['cat-file', '-e', OWN], undefined)).code, 0);
  });
});
