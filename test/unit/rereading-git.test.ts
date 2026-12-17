// rereadingGit: a git call that its deadline killed is asked again, a limited number of times,
// through a fake git that answers call by call.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Git, type GitResult, rereadingGit } from '../../src/workspace/git.ts';

const timedOut: GitResult = {
  code: null,
  stdout: '',
  stderr: 'git timed out after 10000 ms',
  killed: 'timed-out',
};
const answered: GitResult = { code: 0, stdout: 'answer\n', stderr: '' };

/** A git that gives `answers` call by call, the last one for every call after, and records its calls. */
const scripted = (answers: readonly GitResult[]) => {
  const calls: { args: readonly string[]; signal?: AbortSignal }[] = [];
  const git: Git = (_cwd, args, options) => {
    calls.push({ args, ...(options?.signal === undefined ? {} : { signal: options.signal }) });
    return Promise.resolve(answers[Math.min(calls.length, answers.length) - 1] as GitResult);
  };
  return { git, calls };
};

describe('rereadingGit', () => {
  it('asks again a call that timed out, with the same arguments, and returns the second answer', async () => {
    const { git, calls } = scripted([timedOut, answered]);
    const result = await rereadingGit(git)('/clone', ['rev-list', 'a..b']);
    assert.deepEqual(result, answered);
    assert.deepEqual(
      calls.map(({ args }) => args),
      [
        ['rev-list', 'a..b'],
        ['rev-list', 'a..b'],
      ],
    );
  });

  it('asks again after each of two timeouts', async () => {
    const { git, calls } = scripted([timedOut, timedOut, answered]);
    assert.deepEqual(await rereadingGit(git)('/clone', ['diff']), answered);
    assert.equal(calls.length, 3);
  });

  it('asks three times in all of a call that keeps timing out, and returns the timeout', async () => {
    const { git, calls } = scripted([timedOut]);
    assert.deepEqual(await rereadingGit(git)('/clone', ['diff']), timedOut);
    assert.equal(calls.length, 3);
  });

  it('does not ask a fourth time, though the fourth answer would have come in time', async () => {
    const { git, calls } = scripted([timedOut, timedOut, timedOut, answered]);
    assert.deepEqual(await rereadingGit(git)('/clone', ['diff']), timedOut);
    assert.equal(calls.length, 3);
  });

  it('asks once a call that failed for another reason', async () => {
    const failed: GitResult = { code: 128, stdout: '', stderr: 'fatal: bad object\n' };
    const { git, calls } = scripted([failed, answered]);
    assert.deepEqual(await rereadingGit(git)('/clone', ['diff']), failed);
    assert.equal(calls.length, 1);
  });

  it('asks once a call that was killed for too much output', async () => {
    const big: GitResult = { ...timedOut, killed: 'too-much-output' };
    const { git, calls } = scripted([big, answered]);
    assert.deepEqual(await rereadingGit(git)('/clone', ['diff']), big);
    assert.equal(calls.length, 1);
  });

  it('asks nothing again once the call was stopped', async () => {
    const stop = new AbortController();
    const calls: string[] = [];
    const git: Git = () => {
      calls.push('asked');
      stop.abort();
      return Promise.resolve(timedOut);
    };
    const result = await rereadingGit(git)('/clone', ['diff'], { signal: stop.signal });
    assert.deepEqual(result, timedOut);
    assert.deepEqual(calls, ['asked']);
  });

  it('passes the options of the call on to every ask', async () => {
    const stop = new AbortController();
    const { git, calls } = scripted([timedOut, answered]);
    await rereadingGit(git)('/clone', ['diff'], { signal: stop.signal });
    assert.deepEqual(
      calls.map(({ signal }) => signal),
      [stop.signal, stop.signal],
    );
  });
});
