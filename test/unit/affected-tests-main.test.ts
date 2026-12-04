// When node scripts/affected-tests.ts prints (#118): only when the file is the script run, never when
// a test or another script imports it.

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { printWhenMain } from '../../scripts/affected-tests.ts';
import type { OkGit } from '../../src/workspace/worktree-removal-git.ts';

const cwd = '/work/tree';

// A checkout whose git lists one src file that no test imports, and fails on any other command;
// `opened` counts the checkouts the script opened.
const opened: string[] = [];
const checkout = async (where: string) => {
  opened.push(where);
  const git: OkGit = async (_at, args) => {
    assert.equal(args.join(' '), 'ls-files -z --cached --others --exclude-standard -- *.ts');
    return { ok: true, stdout: 'src/cli/lonely.ts\0', stderr: '' };
  };
  return { cwd: where, git, read: async () => 'export const lonely = 1;\n' };
};

describe('printWhenMain', () => {
  beforeEach(() => {
    opened.length = 0;
  });

  it('writes what the command line makes the script print when the file is the script run', async () => {
    const written: string[] = [];
    await printWhenMain(true, ['--untested'], cwd, (text) => written.push(text), checkout);
    assert.deepEqual(written, ['src/cli/lonely.ts\n']);
    assert.deepEqual(opened, [cwd]);
  });

  it('writes nothing, and reads no checkout, when the file is imported', async () => {
    const written: string[] = [];
    await printWhenMain(false, ['--untested'], cwd, (text) => written.push(text), checkout);
    assert.deepEqual(written, []);
    assert.deepEqual(opened, []);
  });
});
