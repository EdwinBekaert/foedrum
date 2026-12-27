// What git answered a shell over git, recorded once from real repositories in a folder under
// test/fixtures/git/ (attempt-worktrees/ for the attempt worktree manager and changedPaths,
// cleanup/ for the cleanup scripts, state-branch/ for the state branch's shell, commit-reads/ for
// the shells that read a commit in the clone, lockfile-refresh/ for the claude runner's lockfile
// refresh, project-files/ for the reader of a repository's own files, each with a README that says
// how), for its tests on git's own output without a process (docs/design/testing/integration.md).

import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { z } from 'zod';
import type { Git } from '../../src/workspace/git.ts';
import { withoutRenameOption } from './renamed-file-patch.ts';

const recording = z.object({
  commits: z.record(z.string(), z.string()),
  layout: z.record(z.string(), z.string()),
  calls: z.array(
    z.object({
      cwd: z.string(),
      args: z.array(z.string()),
      stdin: z.string().optional(),
      code: z.number().nullable(),
      stdout: z.string(),
      stderr: z.string(),
      wrote: z.record(z.string(), z.string()).optional(),
      removed: z.array(z.string()).optional(),
    }),
  ),
});

// The recording's folder, as the recordings write it.
const RECORDED = /\/work(?![\w.-])/g;

// An object id a recording leaves out, so no secret scan takes the fixture for one that holds a key.
const PLACEHOLDER = /<id-([0-9a-f])>/g;

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A git that answers each call with what git answered the same call in the recording `name`, a
 * path under test/fixtures/git/ without its `.json` (`attempt-worktrees/lifecycle`), made
 * in `folder` for the recording's folder: each recorded call once, by its folder, arguments and
 * input. A call the recording holds no answer for fails as git fails on a bad revision. Before it
 * answers, it writes and removes in `folder` the files of the worktrees and their records the
 * recorded call wrote and removed, as git did; `layout` lays out those that were there before the
 * first call. Each `<id-x>` of the recording, x one hexadecimal digit, stands for the object id
 * that is x 40 times, and is put back before the recording is read.
 */
export const gitOnRecording = (name: string, folder: string) => {
  const text = readFileSync(
    join(import.meta.dirname, '..', 'fixtures', 'git', `${name}.json`),
    'utf8',
  ).replace(PLACEHOLDER, (_, digit: string) => digit.repeat(40));
  const { commits, layout, calls } = recording.parse(JSON.parse(text));
  // As the manager resolves its work root: the native real path, short names expanded.
  const base = realpathSync.native(folder);
  // git names a folder with forward slashes on every platform.
  const gitBase = base.split(sep).join('/');
  const asGit = (recorded: string): string => recorded.replace(RECORDED, () => gitBase);
  /** The path in `folder` of a recorded `/work/…` path. */
  const path = (recorded: string): string =>
    join(base, ...recorded.slice('/work/'.length).split('/'));
  const forms = [base, gitBase].map(
    (form) => new RegExp(escaped(form), process.platform === 'win32' ? 'gi' : 'g'),
  );
  const asRecorded = (given: string): string => {
    let result = given;
    for (const form of forms) result = result.replace(form, '/work');
    return result.includes('/work') ? result.replaceAll('\\', '/') : result;
  };
  const write = (files: Record<string, string>): void => {
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(dirname(path(file)), { recursive: true });
      writeFileSync(path(file), asGit(content));
    }
  };
  write(layout);
  const used = new Set<number>();
  const sent: string[][] = [];
  const unanswered: string[][] = [];
  // The scan's patches in the recordings hold no rename, so git prints them the same with rename
  // detection on or off: such a call matches whichever rename option it, or the recording, was made
  // with. Every other call matches by all its arguments.
  const key = (each: readonly string[]): string =>
    (each.includes('--patch') ? withoutRenameOption(each) : each).join('\0');
  const git: Git = async (cwd, args, options) => {
    const call = [asRecorded(cwd), ...args.map(asRecorded)];
    sent.push(call);
    const at = calls.findIndex(
      (each, i) =>
        !used.has(i) &&
        key([each.cwd, ...each.args]) === key(call) &&
        each.stdin === options?.stdin,
    );
    const found = calls[at];
    if (found === undefined) {
      unanswered.push(call);
      return {
        code: 128,
        stdout: '',
        stderr: `fatal: no recorded answer to git ${args.join(' ')}\n`,
      };
    }
    used.add(at);
    write(found.wrote ?? {});
    for (const gone of found.removed ?? []) rmSync(path(gone), { recursive: true, force: true });
    return { code: found.code, stdout: asGit(found.stdout), stderr: asGit(found.stderr) };
  };
  return {
    git,
    commits,
    path,
    /** Each call so far, its folder first, with the recording's folder as `/work`. */
    sent: (): string[][] => sent,
    /** The calls the recording held no answer for: a code that swallows their failure still shows. */
    unanswered: (): string[][] => unanswered,
    /** The recorded calls no call has been answered with yet. */
    unused: (): string[][] =>
      calls.filter((_, i) => !used.has(i)).map((each) => [each.cwd, ...each.args]),
  };
};
