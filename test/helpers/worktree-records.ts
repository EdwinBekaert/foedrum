// The records git keeps of a clone's worktrees, for code over a fake git and fake worktrees:
// each worktree the manager makes gets a record under a common git directory the test owns, and the
// fake git is asked without the two options that name one.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ServeShell } from '../../src/cli/serve.ts';
import type { AttemptWorktrees } from '../../src/workspace/attempt-worktrees-git.ts';
import type { Git } from '../../src/workspace/git.ts';
import { readRecords } from '../../src/workspace/worktree-records.ts';

/** `git` and the worktree managers over it, with a record under `common` of each worktree made. */
export const worktreeRecords = (inner: Git, common: string) => {
  /** The folder of each record, by its directory. */
  const records = new Map<string, string>();
  const record = <T extends { path: string }>(made: T): T => {
    if ([...records.values()].includes(made.path)) return made;
    const dir = join(common, 'worktrees', String(records.size + 1));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'gitdir'), `${join(made.path, '.git')}\n`);
    records.set(dir, made.path);
    return made;
  };
  const git: Git = async (cwd, args, options) => {
    if (args.includes('--git-common-dir')) return { code: 0, stdout: `${common}\n`, stderr: '' };
    const [gitDir = '', workTree = '', ...rest] = args;
    if (!gitDir.startsWith('--git-dir=')) {
      // There git would find its repository through the folder's .git file, which a brewer can write.
      if ([...records.values()].includes(cwd)) {
        throw new Error(`git ran by discovery in the attempt worktree ${cwd}: ${args.join(' ')}`);
      }
      return inner(cwd, args, options);
    }
    const folder = records.get(gitDir.slice('--git-dir='.length));
    if (folder === undefined || folder !== cwd || workTree !== `--work-tree=${folder}`) {
      return { code: 128, stdout: '', stderr: `fatal: not a git repository: ${gitDir}\n` };
    }
    return inner(cwd, rest, options);
  };
  const recorded = (manager: AttemptWorktrees): AttemptWorktrees => ({
    ...manager,
    create: async (...asked) => record(await manager.create(...asked)),
    recreate: async (...asked) => record(await manager.recreate(...asked)),
    fromCommit: async (...asked) => {
      const start = await manager.fromCommit(...asked);
      if (start.kind === 'made') record(start.worktree);
      return start;
    },
  });
  return { git, recorded };
};

/** A serve shell whose git and worktrees keep those records. */
export const withWorktreeRecords = (shell: ServeShell, common: string): ServeShell => {
  const { git, recorded } = worktreeRecords(shell.git, common);
  return {
    ...shell,
    git,
    // Reading the records is real file work, which a loop that only counts its turns would outrun:
    // each turn does the same read, so a slow disk slows both.
    wait: async (...asked) => {
      await shell.wait(...asked);
      await readRecords(common);
    },
    worktrees: async (repository) => recorded(await shell.worktrees(repository)),
  };
};
