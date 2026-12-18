// What git answered the openPullRequest push, recorded once from real repositories
// (test/fixtures/git/push/, whose README says how), for the push's tests on git's own output
// without a process (docs/design/testing/integration.md).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { BranchPush } from '../../src/engine/pull-request-actions.ts';
import { openBranchPush } from '../../src/workspace/branch-push-git.ts';
import type { Git } from '../../src/workspace/git.ts';
import { withoutRenameOption } from './renamed-file-patch.ts';

const recording = z.object({
  commits: z.record(z.string(), z.string()),
  calls: z.array(
    z.object({
      args: z.array(z.string()),
      stdin: z.string().optional(),
      code: z.number().nullable(),
      stdout: z.string(),
      stderr: z.string(),
    }),
  ),
});

/** The token the recordings hold as `<token>`, built at run time so no scanner takes it for one. */
export const RECORDED_TOKEN = ['ghp', 'A1b2'.repeat(9)].join('_');

const clone = join('/work', 'user');

/**
 * The push of the user's clone on a git that answers each call with what git answered it in the
 * recording `name`, the recording's commits by role, and the folders the calls so far ran in other
 * than the clone. A call the recording holds no answer for, by its arguments and its input, fails as
 * git fails on a bad revision.
 */
export const pushOnRecording = (
  name: string,
): { push: BranchPush; commits: Record<string, string>; outsideClone: () => string[] } => {
  const text = readFileSync(
    join(import.meta.dirname, '..', 'fixtures', 'git', 'push', `${name}.json`),
    'utf8',
  ).replaceAll('<token>', RECORDED_TOKEN);
  const { commits, calls } = recording.parse(JSON.parse(text));
  const folders: string[] = [];
  const git: Git = async (cwd, args, options) => {
    folders.push(cwd);
    // The scan's patches in the recordings hold no rename, so git prints them the same with rename
    // detection on or off: such a call matches whichever rename option it, or the recording, was
    // made with (Brewery #401). Every other call matches by all its arguments.
    const key = (each: readonly string[]): string =>
      (each.includes('--patch') ? withoutRenameOption(each) : each).join('\0');
    const call = calls.find(
      (each) => key(each.args) === key(args) && each.stdin === options?.stdin,
    );
    if (call === undefined) {
      return {
        code: 128,
        stdout: '',
        stderr: `fatal: no recorded answer to git ${args.join(' ')}\n`,
      };
    }
    return { code: call.code, stdout: call.stdout, stderr: call.stderr };
  };
  return {
    push: openBranchPush({ git, clone }),
    commits,
    outsideClone: () => folders.filter((folder) => folder !== clone),
  };
};
