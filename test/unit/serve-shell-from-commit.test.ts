// What serve's shell gives the driver for a prove attempt's worktree (ADR 1192g): the manager of a
// repository's worktrees has `fromCommit`, which asks that repository's clone, through a fake git.

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { type ServeSetup, serveSetup } from '../../src/cli/serve-config.ts';
import { serveShell } from '../../src/cli/serve-shell.ts';
import { worktreeClonePath } from '../../src/workspace/attempt-worktrees-git.ts';
import {
  attempt,
  BASE,
  catFileAnswer,
  failed,
  fakeGit,
  ok,
  porcelain,
  suiteFolders,
} from '../helpers/attempt-worktrees.ts';
import { clone, local, serveInputs } from '../helpers/serve-brewery.ts';

describe('serveShell: the worktrees of a repository make a worktree at a commit', () => {
  const nextFolder = suiteFolders('serve-shell-from-commit');
  let workRoot: string;
  let setup: ServeSetup;
  beforeEach(() => {
    workRoot = nextFolder();
    const result = serveSetup(
      serveInputs({ files: { ...serveInputs().files, local: local({ workRoot }) } }),
    );
    setup = result.kind === 'ready' ? result.setup : assert.fail();
  });
  const web = {
    repo: 'acme/web',
    source: 'local',
    base: 'origin/main',
    clone,
    tools: [],
    checks: { build: null, typecheck: null, lint: null, format: null, test: null },
  } as const;

  it("looks for the commit in the repository's clone, and makes the worktree from it", async () => {
    const { calls, git } = fakeGit((_cwd, args) => {
      if (args[0] === 'cat-file') return catFileAnswer(args, true);
      if (args[0] === 'rev-parse') return failed('');
      if (args[0] === 'worktree' && args[1] === 'list') {
        return ok(porcelain([{ path: worktreeClonePath(workRoot, web), branch: 'main' }]));
      }
      return undefined;
    });
    const shell = serveShell(setup, { root: 'brewery', git, out: () => {}, listen: () => {} });
    const manager = await shell.worktrees(web);
    const made = await manager.fromCommit(attempt, BASE);
    assert.equal(made.kind, 'made');
    assert.ok(
      calls.some((call) => call[0] === worktreeClonePath(workRoot, web) && call[1] === 'cat-file'),
      JSON.stringify(calls),
    );
    assert.ok(
      calls.some((call) => call.includes('add')),
      JSON.stringify(calls),
    );
  });
});
