// serveShell gives serve the session a small fix runs in. No process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { serveShell } from '../../src/cli/serve-shell.ts';
import { fakeGit, suiteFolders } from '../helpers/attempt-worktrees.ts';
import { webSetup } from '../helpers/review-verdict.ts';

describe('serveShell and a small fix', () => {
  const nextFolder = suiteFolders('serve-shell-fix');

  it('gives serve a session to run a fix in', () => {
    const { git } = fakeGit(() => undefined);
    const shell = serveShell(webSetup(nextFolder()), {
      root: 'brewery',
      git,
      out: () => {},
      listen: () => {},
      checkout: () => undefined,
      gh: async () => ({ exitCode: 1, stdout: '', stderr: 'no GitHub here', output: '' }),
    });

    assert.equal(typeof shell.fixSession, 'function');
  });
});
