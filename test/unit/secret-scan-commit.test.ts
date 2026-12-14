// The secret scan's commit lookup: the git command it sends, answered here by an exec that returns
// for a commit and throws for a hash git does not know. The matching and the exit codes are tested in secret-scan.test.ts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ProcessOutcome } from '../../scripts/process-runner.ts';
import {
  COMMIT_LOOKUP_MS,
  commitsThrough,
  isCommitThrough,
  run,
} from '../../scripts/secret-scan.ts';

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

// A runner that answers `git cat-file -e` as git does: exit 0 for KNOWN, 1 for any other hash, or
// what `answer` says for a hash it names.
const runnerKnowing = (answer: Record<string, ProcessOutcome> = {}) => {
  const calls: { file: string; args: string[]; cwd: string; timeoutMs: number | undefined }[] = [];
  const runProcess = async (
    file: string,
    args: string[],
    cwd: string,
    options?: { timeoutMs?: number },
  ): Promise<ProcessOutcome> => {
    calls.push({ file, args, cwd, timeoutMs: options?.timeoutMs });
    const sha = (args[2] ?? '').replace('^{commit}', '');
    return answer[sha] ?? { exitCode: sha === KNOWN ? 0 : 1, output: '' };
  };
  return { runProcess, calls };
};

describe('commitsThrough', () => {
  it('asks git in the checkout about each hash, with cat-file -e on <hash>^{commit}', async () => {
    const { runProcess, calls } = runnerKnowing();
    await commitsThrough(runProcess, 'checkout')([KNOWN, UNKNOWN]);
    assert.deepEqual(
      calls.map(({ file, args, cwd }) => ({ file, args, cwd })),
      [
        { file: 'git', args: ['cat-file', '-e', `${KNOWN}^{commit}`], cwd: 'checkout' },
        { file: 'git', args: ['cat-file', '-e', `${UNKNOWN}^{commit}`], cwd: 'checkout' },
      ],
    );
  });

  it('gives each lookup a deadline of 10 s', async () => {
    assert.equal(COMMIT_LOOKUP_MS, 10_000);
    const { runProcess, calls } = runnerKnowing();
    await commitsThrough(runProcess, 'checkout')([KNOWN]);
    assert.deepEqual(
      calls.map(({ timeoutMs }) => timeoutMs),
      [COMMIT_LOOKUP_MS],
    );
  });

  it('holds a hash git knows as a commit, and not one it does not', async () => {
    const { runProcess } = runnerKnowing();
    assert.deepEqual(
      await commitsThrough(runProcess, 'checkout')([KNOWN, UNKNOWN]),
      new Set([KNOWN]),
    );
  });

  it('leaves out a hash whose lookup failed to start or was killed at its deadline', async () => {
    const { runProcess } = runnerKnowing({
      [KNOWN]: { exitCode: null, output: '', killed: 'timed-out' },
    });
    assert.deepEqual(await commitsThrough(runProcess, 'checkout')([KNOWN]), new Set());
  });
});

describe('run with the commit lookup of git', () => {
  const scan = async (text: string, answer: Record<string, ProcessOutcome> = {}) => {
    const out: string[] = [];
    const { runProcess, calls } = runnerKnowing(answer);
    const status = await run(['summary.md'], {
      readFile: () => text,
      commits: commitsThrough(runProcess, 'checkout'),
      out: (line) => out.push(line),
      err: () => undefined,
    });
    return { status, out: out.join(''), asked: calls.map(({ args }) => args[2]) };
  };

  it('exits 0 for a summary whose only long hex string is a commit of the repository', async () => {
    assert.deepEqual(await scan(`Base \`${KNOWN}\`\n`), {
      status: 0,
      out: '',
      asked: [`${KNOWN}^{commit}`],
    });
  });

  it('exits 1 for a long hex string that git does not know as a commit', async () => {
    const { status, out } = await scan(`Base \`${UNKNOWN}\`\n`);
    assert.equal(status, 1);
    assert.match(out, /^line 1: long hexadecimal string/);
  });

  it('exits 1 for a commit whose lookup git could not answer', async () => {
    const { status, out } = await scan(`Base \`${KNOWN}\`\n`, {
      [KNOWN]: { exitCode: null, output: '', killed: 'timed-out' },
    });
    assert.equal(status, 1);
    assert.match(out, /^line 1: long hexadecimal string/);
  });

  it('asks once per hash of 40 characters, and never about a shorter one', async () => {
    const short = KNOWN.slice(0, 32);
    const { asked } = await scan(`${KNOWN}\n${short}\n${KNOWN}\n`);
    assert.deepEqual(asked, [`${KNOWN}^{commit}`]);
  });
});
