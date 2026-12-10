// The older test files of a repository at a commit that a change to some paths reaches, read from
// git: the test files of the base's test map, with their text. None when git or the map cannot say:
// the Gauger then gets no list, and its own search stays. The rules are
// docs/design/checks/red-proof.md's.

import { olderTestsReaching } from '../checks/older-tests.ts';
import { areaOf, effectiveMap, type ReadTestMapAt } from '../checks/test-map.ts';
import { foldsCase } from '../platform/paths.ts';
import type { Git } from '../workspace/git.ts';
import { blobTexts } from './house-yeast.ts';

/** As much as the listing and the text of a repository's test files may hold. */
const MAX_BYTES = 16 * 1024 * 1024;

/** How long git may take to list the files or print them. */
const READ_MS = 30_000;

export interface OlderTestsSources {
  git: Git;
  /** The clone of a repository, where git reads the commit. */
  clone: (repo: string) => string;
  testMap: ReadTestMapAt;
  platform?: NodeJS.Platform;
  /** Says once why a repository's list could not be built. */
  say?: (message: string) => void;
}

/** The test files of `repo` at `base` that a change to `touched` reaches, sorted by path. */
export const olderTestsReader =
  ({ git, clone, testMap, platform }: OlderTestsSources) =>
  async (repo: string, base: string, touched: readonly string[]): Promise<string[]> => {
    const map = await testMap(repo, base);
    if (map.kind !== 'map') return [];
    const foldCase = foldsCase(platform);
    const modules = effectiveMap(map.map, undefined, { atBase: [], deleted: [] }, foldCase);
    const cwd = clone(repo);
    const options = { maxOutputBytes: MAX_BYTES, timeoutMs: READ_MS };
    const listed = await git(cwd, ['ls-tree', '-r', '-z', '--full-tree', base], options);
    if (listed.code !== 0) return [];
    const blobs = listed.stdout.split('\0').flatMap((entry) => {
      const [, blob, path] = /^100(?:644|755) blob ([0-9a-f]+)\t(.+)$/s.exec(entry) ?? [];
      return blob !== undefined &&
        path !== undefined &&
        areaOf(modules, path, foldCase)?.area === 'tests'
        ? [{ path, blob }]
        : [];
    });
    const printed = await git(cwd, ['cat-file', '--batch'], {
      ...options,
      stdin: `${blobs.map(({ blob }) => blob).join('\n')}\n`,
    });
    if (printed.code !== 0) return [];
    let files: ReturnType<typeof blobTexts>;
    try {
      files = blobTexts(blobs, printed.stdout);
    } catch {
      return [];
    }
    const texts = new Map(
      files.flatMap((file) => ('text' in file ? [[file.path, file.text]] : [])),
    );
    return olderTestsReaching(touched, texts, modules, { foldCase });
  };
