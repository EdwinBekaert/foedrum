// `readFileAt`, the red proof's read of a file as a commit held it, on an injected git.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileAt } from '../../src/checks/step-commits.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';

const commit = 'e'.repeat(40);

describe('readFileAt', () => {
  it('reads the blob of the path at the commit in the given clone', async () => {
    const calls: { cwd: string; args: readonly string[] }[] = [];
    const git: Git = (cwd, args) => {
      calls.push({ cwd, args });
      return Promise.resolve({ code: 0, stdout: "test('a', () => {});\n", stderr: '' });
    };
    const read = await readFileAt(git, '/work/clone.git', commit, 'test/a.test.mjs');
    assert.deepEqual(read, { text: "test('a', () => {});\n" });
    assert.deepEqual(calls, [
      { cwd: '/work/clone.git', args: ['cat-file', 'blob', `${commit}:test/a.test.mjs`] },
    ]);
  });

  it("names git's last line of stderr when it cannot read the file", async () => {
    const git: Git = () =>
      Promise.resolve({
        code: 128,
        stdout: '',
        stderr: 'warning: x\nfatal: path does not exist\n',
      } satisfies GitResult);
    const read = await readFileAt(git, '/c', commit, 'test/a.test.mjs');
    assert.deepEqual(read, { error: 'fatal: path does not exist' });
  });

  it('names the exit code when git wrote nothing to stderr', async () => {
    const git: Git = () => Promise.resolve({ code: 3, stdout: '', stderr: '' });
    const read = await readFileAt(git, '/c', commit, 'test/a.test.mjs');
    assert.deepEqual(read, { error: 'git exited with 3' });
  });
});
