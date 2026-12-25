// The decision records a change asks its reader for, read from git in the clone: the list the
// design-conformance lens is given. src/checks/adr-list.ts decides; this reader asks git.

import { diffArgs, listAdrs } from '../checks/adr-list.ts';
import { type AdrFile, isRecordName } from '../checks/adr-records.ts';
import type { Git } from '../workspace/git.ts';
import { readBlobs, type SizedBlob } from '../workspace/git-blobs.ts';
import { createCloneReads } from './clone-reads.ts';

const FOLDER = 'docs/adr/';

/**
 * The most records one `git cat-file` call prints: the folder is about as large as the runner's
 * default output limit, which kills git past it.
 */
const PART_BYTES = 3 * 1024 * 1024;

/** The most of the coloured diff git prints: the lines the change wrote that come after it are not seen. */
const DIFF_BYTES = 8 * 1024 * 1024;

/** The records `git ls-tree -z -l` lists, each with its file name in the folder as its path. */
const recordsListed = (listed: string): SizedBlob[] =>
  listed.split('\0').flatMap((entry): SizedBlob[] => {
    const [, blob, size, path] =
      /^100(?:644|755) blob ([0-9a-f]+) +(\d+)\t(.+)$/s.exec(entry) ?? [];
    const name = path?.slice(FOLDER.length);
    return blob !== undefined && size !== undefined && name !== undefined && isRecordName(name)
      ? [{ path: name, blob, size: Number(size) }]
      : [];
  });

export interface AdrListSources {
  git: Git;
  /** The clone of a repository, where git reads the change. */
  clone: (repo: string) => string;
}

/**
 * The text of the list for the change of `repo` from the commit `since` to `head`; a failed read
 * throws an error that names the repository.
 */
export const adrListReader = (sources: AdrListSources) => {
  const { gitIn } = createCloneReads(sources);
  return async (repo: string, since: string, head: string): Promise<string> => {
    const why = `the decision records of ${repo} were not read`;
    // A failed call throws an error that starts with `why`; with `keepCut`, the start of an output
    // git was stopped for printing past its limit is kept.
    const ask = gitIn(repo, why);
    // Asked by path, so that a commit without the folder lists nothing and does not fail.
    const listIn = async (rev: string): Promise<SizedBlob[]> =>
      recordsListed(await ask(['ls-tree', '-z', '-l', '--full-tree', rev, '--', FOLDER]));
    const atBase = await listIn(since);
    const changed = (
      await ask([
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
    // A record the change adds is read at its head, where it stands: one the head has and the
    // start has not.
    const known = new Set(atBase.map(({ path }) => path));
    const added = (await listIn(head)).filter(({ path }) => !known.has(path));
    const texts = await readBlobs([...atBase, ...added], {
      partBytes: PART_BYTES,
      // `ask` throws on any failure, output past the limit too: a record is never left out.
      print: async (stdin) => ({ stdout: await ask(['cat-file', '--batch'], { stdin }) }),
      why,
    });
    const records = texts.map((file): AdrFile => {
      if ('unreadable' in file)
        throw new Error(`${why}: ${FOLDER}${file.path}: ${file.unreadable}`);
      return { name: file.path, text: file.text };
    });
    const diff = await ask(diffArgs(`${since}..${head}`), {
      maxOutputBytes: DIFF_BYTES,
      keepCut: true,
    });
    return listAdrs({ records, changed, diff });
  };
};
