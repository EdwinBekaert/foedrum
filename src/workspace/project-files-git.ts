// A repository's recipes, brewers and lenses, read from git's objects at a commit in the clone,
// never from a worktree. Nothing calls it yet.

import type { ProjectFiles } from '../engine/project-files.ts';
import { type BreweryFile, MAX_INPUT_BYTES } from '../engine/recipe-files.ts';
import { aborts, asked, fullSha, gitOutput, inClone } from './clone-git.ts';
import { type Git, gitFailure } from './git.ts';
import { readBlobs, type SizedBlob } from './git-blobs.ts';

/** The files under `.foedrum/` of `clone` at `commit`, a full commit sha. */
export type ReadProjectFiles = (
  clone: string,
  commit: string,
  signal?: AbortSignal,
) => Promise<ProjectFiles>;

const FOLDERS = ['.foedrum/recipes/', '.foedrum/brewers/', '.foedrum/lenses/'];

/** The files of those folders that count, as those the Brewery's own folders list. */
const COUNTED =
  /^\.foedrum\/(?:recipes\/[^/]+\.jsonc|brewers\/[^/]+\.md|lenses\/(?:(?:diff|plan)\/)?[^/]+\.md)$/;

/** An entry of `git ls-tree -l`: `<mode> <type> <object> <size>\t<path>`, a submodule's size `-`. */
const ENTRY = /^(\d+) \w+ ([0-9a-f]+) +(\d+|-)\t(.+)$/s;

/** Why an entry of these modes is no file: what it points at is not the commit's own text. */
const NO_FILE: Readonly<Record<string, string>> = {
  '120000': 'it is a link, which is not followed: put the file itself there',
  '160000': 'it is a submodule, which is not followed: put the files themselves there',
};

/** The most one `git cat-file` call prints: a file of the largest size, also when it is no text. */
const PART_BYTES = 4 * MAX_INPUT_BYTES;

async function readAt(
  git: Git,
  clone: string,
  commit: string,
  signal: AbortSignal | undefined,
): Promise<ProjectFiles> {
  const options = aborts(signal);
  const listed = await gitOutput(
    git,
    clone,
    ['ls-tree', '-r', '-l', '-z', commit, '--', ...FOLDERS],
    options,
  );
  const refused: BreweryFile[] = [];
  const blobs: SizedBlob[] = [];
  for (const entry of listed.split('\0')) {
    const [, mode = '', blob = '', size, path] = ENTRY.exec(entry) ?? [];
    if (path === undefined) continue;
    const noFile = NO_FILE[mode];
    if (noFile !== undefined) refused.push({ path, unreadable: noFile });
    else if (!COUNTED.test(path)) continue;
    else if (Number(size) > MAX_INPUT_BYTES) {
      refused.push({ path, unreadable: `it is larger than ${MAX_INPUT_BYTES} bytes` });
    } else blobs.push({ path, blob, size: Number(size) });
  }
  const print = async (stdin: string) => {
    const printed = await git(clone, ['cat-file', '--batch'], {
      ...options,
      stdin,
      maxOutputBytes: PART_BYTES,
    });
    if (printed.code === 0) return { stdout: printed.stdout };
    const failure = new Error(`git cat-file failed: ${gitFailure(printed)}`);
    if (printed.killed === 'too-much-output') return { tooMuch: failure };
    throw failure;
  };
  const files = [...refused, ...(await readBlobs(blobs, { partBytes: PART_BYTES, print }))];
  const under = (kind: keyof ProjectFiles) =>
    files.filter(({ path }) => path.startsWith(`.foedrum/${kind}/`));
  return { recipes: under('recipes'), brewers: under('brewers'), lenses: under('lenses') };
}

/** Reads each commit of a clone once: its files never change. A read that fails is not kept. */
export function projectFilesReader(shared: Git): ReadProjectFiles {
  const git = inClone(shared);
  const reads = new Map<string, (signal?: AbortSignal) => Promise<ProjectFiles>>();
  return async (clone, commit, signal) => {
    // A full sha, so that nothing reaches git as an option or a revision expression.
    const at = fullSha(commit);
    const key = `${clone}\0${at}`;
    const read = reads.get(key) ?? asked((stop) => readAt(git, clone, at, stop));
    reads.set(key, read);
    return read(signal);
  };
}
