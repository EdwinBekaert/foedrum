// A git that holds a remote's branches and the worktrees added to a clone, for the tests of the
// learning worktrees and of serve's shell around them. It answers the commands the shells use for
// refs, worktrees, commits and pushes, in the shape git prints them, and makes the folders git
// would make; nothing else is run. Which command line a shell uses to ask is left to the shell:
// a revision is a sha, `origin/<branch>` or `refs/remotes/origin/<branch>`, and a worktree is
// added with or without `--detach` or a branch of its own.

import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Git, GitOptions, GitResult } from '../../src/workspace/git.ts';
import { type Call, failed, ok, porcelain } from './attempt-worktrees.ts';

export const MAIN = 'a'.repeat(40);
export const DEVELOP = '9'.repeat(40);
/** The commit every `git commit` of the simulation makes. */
export const COMMITTED = 'd'.repeat(40);

const SHA = /^[0-9a-f]{40}$/;
const REMOTE_REF = /^(?:refs\/remotes\/)?origin\/(.+?)(?:\^\{commit\})?$/;
const HEADS = /^refs\/heads\/(.+?)(?:\^\{commit\})?$/;

/** A worktree as git was asked to add it. */
export interface AddedWorktree {
  path: string;
  /** The commit it was added at, as the simulation resolved the revision it was asked for. */
  at: string;
  /** The commit it is at now: `at`, until a commit is made in it. */
  head: string;
}

export interface LearningGitOptions {
  /** The branches the remote holds, by name without `origin/`, and their tips. */
  remote?: Record<string, string>;
  /**
   * Branches the clone still tracks from an earlier fetch though the remote has dropped them,
   * by name without `origin/`: a fetch that prunes forgets them, one that does not keeps them.
   */
  stale?: Record<string, string>;
  /** The files each commit holds, by its sha and then their path; a commit without holds none. */
  files?: Record<string, Record<string, string>>;
  /** Whether the worktrees hold changes to commit; default they do. */
  dirty?: boolean;
}

/** The revision git was asked to start a worktree at, as a sha; undefined for one git cannot read. */
const resolve = (revision: string, remote: Record<string, string>): string | undefined => {
  if (SHA.test(revision)) return revision;
  const name = REMOTE_REF.exec(revision)?.[1] ?? HEADS.exec(revision)?.[1];
  return name === undefined ? undefined : remote[name];
};

/** The folder and the revision of a `git worktree add`, past its options. */
const addedAt = (args: readonly string[]): { path: string; revision: string } | undefined => {
  const dashes = args.indexOf('--');
  if (dashes >= 0) {
    const [path, revision] = args.slice(dashes + 1);
    return path === undefined || revision === undefined ? undefined : { path, revision };
  }
  const rest = args.slice(2);
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i] ?? '';
    if (arg === '-b' || arg === '-B') i++;
    else if (!arg.startsWith('-')) positional.push(arg);
  }
  const [path, revision] = positional;
  return path === undefined || revision === undefined ? undefined : { path, revision };
};

/** The id the simulation gives a file's text. */
const blobOf = (text: string): string => createHash('sha1').update(text).digest('hex');

/** A git with a remote and the worktrees added to its clone. */
export const learningGit = (options: LearningGitOptions = {}) => {
  const remote: Record<string, string> = { main: MAIN, ...options.remote };
  // The remote-tracking branches of the clone: what its last fetch left, as the remote held them.
  const tracking: Record<string, string> = { ...options.stale, ...remote };
  const state = { dirty: options.dirty ?? true, fetching: 0, mostFetching: 0 };
  const calls: Call[] = [];
  const given: (GitOptions | undefined)[] = [];
  const worktrees = new Map<string, AddedWorktree>();
  const noRevision = failed('fatal: Needed a single revision\n');

  const blobs = new Map(
    Object.values(options.files ?? {}).flatMap((held) =>
      Object.values(held).map((text) => [blobOf(text), text] as const),
    ),
  );

  const answer = async (
    cwd: string,
    args: readonly string[],
    stdin?: string,
  ): Promise<GitResult> => {
    if (args.includes('--show-object-format')) return ok(`${join(cwd, '.git')}\nsha1\n`);
    const first = args[0] ?? '';
    // The git directory of Foedrum's own, which the base fetch makes and reads.
    if (first.startsWith('--git-dir=')) {
      const [, command = ''] = args;
      if (command === 'init') mkdirSync(first.slice('--git-dir='.length), { recursive: true });
      if (command === 'rev-parse') {
        const tip = resolve(args.at(-1) ?? '', remote);
        return tip === undefined ? noRevision : ok(`${tip}\n`);
      }
      return ok();
    }
    switch (first) {
      case 'clone':
        mkdirSync(args.at(-1) ?? '', { recursive: true });
        return ok();
      case 'fetch':
        state.fetching++;
        state.mostFetching = Math.max(state.mostFetching, state.fetching);
        // Long enough for a second fetch started beside it to show.
        await new Promise((done) => setTimeout(done, 1));
        state.fetching--;
        Object.assign(tracking, remote);
        if (args.includes('--prune')) {
          for (const name of Object.keys(tracking)) if (!(name in remote)) delete tracking[name];
        }
        return ok();
      case 'ls-remote': {
        const ref = args.at(-1) ?? '';
        const tip = remote[ref.replace(/^refs\/heads\//, '')];
        return ok(tip === undefined ? '' : `${tip}\t${ref}\n`);
      }
      case 'merge-base':
        // Nothing the tests push is on the line to the base.
        return { code: 1, stdout: '', stderr: '' };
      case 'rev-parse': {
        if (args.includes('--git-common-dir')) return ok(`${join(cwd, '.git')}\n`);
        const revision = args.at(-1) ?? '';
        if (revision.replace(/\^\{commit\}$/, '') === 'HEAD') {
          const here = [...worktrees.values()].find(({ path }) => path === cwd);
          return here === undefined ? noRevision : ok(`${here.head}\n`);
        }
        const tip = resolve(revision, tracking);
        return tip === undefined ? { code: 1, stdout: '', stderr: '' } : ok(`${tip}\n`);
      }
      case 'ls-tree': {
        const dashes = args.indexOf('--');
        const held = options.files?.[resolve(args[dashes - 1] ?? '', tracking) ?? ''] ?? {};
        const listed = Object.entries(held).filter(([path]) =>
          args.slice(dashes + 1).some((folder) => path.startsWith(folder)),
        );
        return ok(
          listed
            .map(
              ([path, text]) => `100644 blob ${blobOf(text)} ${Buffer.byteLength(text)}\t${path}\0`,
            )
            .join(''),
        );
      }
      case 'cat-file':
        return ok(
          (stdin ?? '')
            .split('\n')
            .filter((id) => id !== '')
            .map((id) => {
              const text = blobs.get(id) ?? '';
              return `${id} blob ${Buffer.byteLength(text)}\n${text}\n`;
            })
            .join(''),
        );
      case 'worktree': {
        if (args[1] === 'list') {
          return ok(porcelain([...worktrees.values()].map(({ path }) => ({ path }))));
        }
        if (args[1] !== 'add') return ok();
        const added = addedAt(args);
        const at = added === undefined ? undefined : resolve(added.revision, tracking);
        if (added === undefined || at === undefined) return failed('fatal: invalid reference\n');
        mkdirSync(added.path, { recursive: true });
        writeFileSync(join(added.path, '.git'), `gitdir: ${join(cwd, 'worktrees', 'x')}\n`);
        worktrees.set(added.path, { path: added.path, at, head: at });
        return ok();
      }
      case 'status':
        return ok(state.dirty ? ' M x\0' : '');
      case 'diff':
      case 'diff-index':
        return { code: state.dirty ? 1 : 0, stdout: '', stderr: '' };
      case 'commit': {
        const here = [...worktrees.values()].find(({ path }) => path === cwd);
        if (here === undefined || !state.dirty) return failed('nothing to commit\n');
        here.head = COMMITTED;
        return ok();
      }
      default:
        return ok();
    }
  };

  const git: Git = async (cwd, args, extra) => {
    calls.push([cwd, ...args]);
    given.push(extra);
    return answer(cwd, args, extra?.stdin);
  };
  return { git, calls, given, added: worktrees, state, remote };
};

/** The calls that ran `command` (its first argument), in the order they ran. */
export const callsOf = (calls: readonly Call[], command: string): Call[] =>
  calls.filter(([, first]) => first === command);
