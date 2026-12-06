// The secret scan's commit lookup (#1530), in place of the removed test/integration/secret-scan.test.ts:
// the git command it sends, answered here by an exec that returns for a commit and throws for a
// hash git does not know. The matching and the exit codes are tested in secret-scan.test.ts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isCommitThrough, run } from '../../scripts/secret-scan.ts';

// Built at run time, so the source never holds a long hexadecimal string.
const KNOWN = `${'ab12cd'.repeat(6)}ef01`;
const UNKNOWN = `${'c0ffee'.repeat(6)}beef`;

// An exec that knows the commit KNOWN and, as execFileSync does for a failing git, throws for any
// other.
const execKnowing = () => {
  const calls: { file: string; args: string[] }[] = [];
  const exec = (file: string, args: string[]) => {
    calls.push({ file, args });
    if (args[2] !== `${KNOWN}^{commit}`) throw new Error('Command failed: git cat-file');
  };
  return { exec, calls };
};

describe('isCommitThrough', () => {
  it('asks git whether the hash is a commit, with cat-file -e on <hash>^{commit}', () => {
    const { exec, calls } = execKnowing();
    isCommitThrough(exec)(KNOWN);
    assert.deepEqual(calls, [{ file: 'git', args: ['cat-file', '-e', `${KNOWN}^{commit}`] }]);
  });

  it('is true for a hash git knows as a commit', () => {
    assert.equal(isCommitThrough(execKnowing().exec)(KNOWN), true);
  });

  it('is false for a hash git does not know as a commit', () => {
    assert.equal(isCommitThrough(execKnowing().exec)(UNKNOWN), false);
  });
});

describe('run with the commit lookup of git', () => {
  const scan = (text: string) => {
    const out: string[] = [];
    const status = run(['summary.md'], {
      readFile: () => text,
      isCommit: isCommitThrough(execKnowing().exec),
      out: (line) => out.push(line),
      err: () => undefined,
    });
    return { status, out: out.join('') };
  };

  it('exits 0 for a summary whose only long hex string is a commit of the repository', () => {
    assert.deepEqual(scan(`Base \`${KNOWN}\`\n`), { status: 0, out: '' });
  });

  it('exits 1 for a long hex string that git does not know as a commit', () => {
    const { status, out } = scan(`Base \`${UNKNOWN}\`\n`);
    assert.equal(status, 1);
    assert.match(out, /^line 1: long hexadecimal string/);
  });
});
