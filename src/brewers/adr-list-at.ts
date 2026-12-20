// The decision records a change asks its reader for, read from git in the clone: the list the
// design-conformance lens is given. src/checks/adr-list.ts decides; this reader asks git.

import { diffArgs, listAdrs } from '../checks/adr-list.ts';
import { type AdrFile, isRecordName } from '../checks/adr-records.ts';
import { messageOf } from '../platform/errors.ts';
import { inClone } from '../workspace/clone-git.ts';
import { type Git, type GitOptions, gitFailure } from '../workspace/git.ts';
import { blobTexts } from '../workspace/git-blobs.ts';

const FOLDER = 'docs/adr/';

/**
 * The most records one `git cat-file` call prints: the folder is about as large as the runner's
 * default output limit, which kills git past it.
 */
const PART_BYTES = 3 * 1024 * 1024;

/** The most of the coloured diff git prints: the lines the change wrote that come after it are not seen. */
const DIFF_BYTES = 8 * 1024 * 1024;

interface Stored {
  /** The record's file name in the folder. */
  path: string;
  blob: string;
  size: number;
}

/** The records `git ls-tree -z -l` lists. */
const recordsListed = (listed: string): Stored[] =>
  listed.split('\0').flatMap((entry): Stored[] => {
    const [, blob, size, path] =
      /^100(?:644|755) blob ([0-9a-f]+) +(\d+)\t(.+)$/s.exec(entry) ?? [];
    const name = path?.slice(FOLDER.length);
    return blob !== undefined && size !== undefined && name !== undefined && isRecordName(name)
      ? [{ path: name, blob, size: Number(size) }]
      : [];
  });

/** What `git cat-file --batch` prints around a record's bytes: its id and size line, and a newline. */
const printed = ({ blob, size }: Stored): number =>
  Buffer.byteLength(`${blob} blob ${size}\n`) + 1 + size;

/** The records in parts that each print up to the cap. */
const inParts = (records: readonly Stored[]): Stored[][] => {
  const parts: Stored[][] = [];
  let bytes = 0;
  for (const record of records) {
    const last = parts.at(-1);
    if (last === undefined || bytes + printed(record) > PART_BYTES) {
      parts.push([record]);
      bytes = printed(record);
    } else {
      last.push(record);
      bytes += printed(record);
    }
  }
  return parts;
};

export interface AdrListSources {
  git: Git;
  /** The clone of a repository, where git reads the change. */
  clone: (repo: string) => string;
}

/**
 * The text of the list for the change of `repo` from the commit `since` to `head`; a failed read
 * throws an error that names the repository.
 */
export const adrListReader = ({ git: raw, clone }: AdrListSources) => {
  const git = inClone(raw);
  return async (repo: string, since: string, head: string): Promise<string> => {
    const cwd = clone(repo);
    // With `keepCut`, the start of an output git was stopped for printing past its limit.
    const ask = async (
      what: string,
      args: readonly string[],
      { keepCut = false, ...options }: GitOptions & { keepCut?: boolean } = {},
    ): Promise<string> => {
      const result = await git(cwd, args, options);
      if (result.code === 0 || (keepCut && result.killed === 'too-much-output')) {
        return result.stdout;
      }
      throw new Error(`git ${what} failed: ${gitFailure(result)}`);
    };
    // Asked by path, so that a commit without the folder lists nothing and does not fail.
    const listIn = async (rev: string): Promise<Stored[]> =>
      recordsListed(
        await ask('ls-tree', ['ls-tree', '-z', '-l', '--full-tree', rev, '--', FOLDER]),
      );
    try {
      const atBase = await listIn(since);
      const changed = (
        await ask('diff', [
          'diff',
          '--name-only',
          '-z',
          '--no-renames',
          '--no-color',
          '--no-ext-diff',
          '--no-textconv',
          since,
          head,
        ])
      )
        .split('\0')
        .filter((path) => path !== '');
      // A record the change adds is read at its head, where it stands.
      const known = new Set(atBase.map(({ path }) => path));
      const touched = new Set(
        changed.filter((path) => path.startsWith(FOLDER)).map((path) => path.slice(FOLDER.length)),
      );
      const added = (await listIn(head)).filter(
        ({ path }) => touched.has(path) && !known.has(path),
      );
      const records: AdrFile[] = [];
      for (const part of inParts([...atBase, ...added])) {
        const batch = await ask('cat-file', ['cat-file', '--batch'], {
          stdin: `${part.map(({ blob }) => blob).join('\n')}\n`,
        });
        for (const file of blobTexts(part, batch)) {
          if ('unreadable' in file) throw new Error(`${FOLDER}${file.path}: ${file.unreadable}`);
          records.push({ name: file.path, text: file.text });
        }
      }
      const diff = await ask('diff', diffArgs(`${since}..${head}`), {
        maxOutputBytes: DIFF_BYTES,
        keepCut: true,
      });
      return listAdrs({ records, changed, diff });
    } catch (error) {
      throw new Error(`the decision records of ${repo} were not read: ${messageOf(error)}`);
    }
  };
};
