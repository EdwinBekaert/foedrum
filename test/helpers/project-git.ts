// A fake git that holds each clone's `.foedrum/` folder per commit, for the tests of a
// repository's own files: it answers the listing and the blobs as git does, and keeps which commits
// were listed. Every other question a serve or a brew asks of a clone gets the answer of one with
// nothing to say. No process starts.

import { createHash } from 'node:crypto';
import type { Git, GitResult } from '../../src/workspace/git.ts';

/** The files of one `.foedrum/` folder, each by its path under it. */
export type Folder = Readonly<Record<string, string>>;

/** The commits of each clone, by the clone's folder, each with its `.foedrum/` folder. */
export type Clones = Readonly<Record<string, Readonly<Record<string, Folder>>>>;

export interface ProjectGit {
  git: Git;
  /** Each listing of a `.foedrum/` folder, as `<clone> <commit>`, in order. */
  listed: string[];
  /** The commits git can no longer read. */
  lost: Set<string>;
  /** Called on each listing before it is answered. */
  onListed: (clone: string, commit: string) => void;
}

const answered = (stdout = ''): GitResult => ({ code: 0, stdout, stderr: '' });
const failed = (stderr: string): GitResult => ({ code: 128, stdout: '', stderr: `${stderr}\n` });
const blobId = (text: string): string => createHash('sha1').update(text).digest('hex');

export const projectGit = (clones: Clones): ProjectGit => {
  const blobs = new Map<string, string>();
  const folderAt = (clone: string, commit: string): Folder | undefined =>
    project.lost.has(commit) ? undefined : clones[clone]?.[commit];

  const listing = (folder: Folder): string =>
    Object.entries(folder)
      .map(([path, text]) => {
        const id = blobId(text);
        blobs.set(id, text);
        return `100644 blob ${id} ${Buffer.byteLength(text)}\t.foedrum/${path}\0`;
      })
      .join('');

  const printed = (stdin: string): string =>
    stdin
      .split('\n')
      .filter((id) => id !== '')
      .map((id) => {
        const text = blobs.get(id);
        return text === undefined
          ? `${id} missing\n`
          : `${id} blob ${Buffer.byteLength(text)}\n${text}\n`;
      })
      .join('');

  const git: Git = async (cwd, args, options) => {
    const [command, flag] = args;
    if (command === 'ls-tree') {
      // Another listing under `.foedrum/`, such as of the house-yeast rules, finds nothing here.
      if (!args.some((arg) => /^\.foedrum\/(?:(?:recipes|brewers|lenses)\/)?$/.test(arg))) {
        return answered();
      }
      const commit = args.find((arg) => /^[0-9a-f]{40}$/.test(arg)) ?? '';
      project.listed.push(`${cwd} ${commit}`);
      project.onListed(cwd, commit);
      const folder = folderAt(cwd, commit);
      return folder === undefined
        ? failed(`fatal: not a tree object: ${commit}`)
        : answered(listing(folder));
    }
    if (command === 'cat-file' && flag === '--batch')
      return answered(printed(options?.stdin ?? ''));
    if (command === 'cat-file' && (flag === '-e' || flag === '-t')) {
      const commit = (args[2] ?? '').replace(/\^\{\w+\}$/, '');
      return folderAt(cwd, commit) === undefined
        ? failed(`fatal: Not a valid object name ${commit}`)
        : answered(flag === '-t' ? 'commit\n' : '');
    }
    // The change a Taster of a diff is given: no commit and no file differs.
    if (args.includes('log') || args.includes('diff')) return answered();
    // A recorded merge is on the line to its tip, and a claimed pull request's change starts at a
    // commit of its own.
    if (command === 'merge-base') {
      return answered(flag === '--is-ancestor' ? '' : `${'b'.repeat(40)}\n`);
    }
    throw new Error(`the fake git has no answer to: ${args.join(' ')}`);
  };

  const project: ProjectGit = { git, listed: [], lost: new Set(), onListed: () => {} };
  return project;
};
