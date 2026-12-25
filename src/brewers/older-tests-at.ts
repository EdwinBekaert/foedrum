// The older test files of a repository at a commit that a change to some paths reaches, read from
// git: the test files of the base's test map, ranked and capped. When git or the map cannot say, the
// answer is one line that says why, so the Gauger is told and its own search stays. The rules are
// docs/design/checks/red-proof.md's.

import { capOlderTests, MAX_LISTED, olderTestsReaching } from '../checks/older-tests.ts';
import { areaOf, effectiveMap, type ReadTestMapAt } from '../checks/test-map.ts';
import { joinedWithSemicolons, messageOf } from '../platform/errors.ts';
import { foldsCase } from '../platform/paths.ts';
import { type Git, gitFailure } from '../workspace/git.ts';
import { readBlobs, type SizedBlob } from '../workspace/git-blobs.ts';

/** As much as one git call may print: the listing, or the text of one part of the test files. */
const MAX_BYTES = 16 * 1024 * 1024;

/** How long one git call may take. */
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

/**
 * The lines of the list for `repo` at `base` that a change to `touched` reaches: the ranked test
 * files, capped, or one line that says why the list could not be built.
 */
export const olderTestsReader = ({ git, clone, testMap, platform, say }: OlderTestsSources) => {
  const said = new Set<string>();
  return async (repo: string, base: string, touched: readonly string[]): Promise<string[]> => {
    try {
      const map = await testMap(repo, base);
      if (map.kind === 'none') throw new Error('the repository has no test map');
      if (map.kind !== 'map') throw new Error(map.reason);
      const foldCase = foldsCase(platform);
      const modules = effectiveMap(map.map, undefined, { atBase: [], deleted: [] }, foldCase);
      const cwd = clone(repo);
      const options = { maxOutputBytes: MAX_BYTES, timeoutMs: READ_MS };
      const listed = await git(cwd, ['ls-tree', '-r', '-l', '-z', '--full-tree', base], options);
      if (listed.code !== 0) throw new Error(gitFailure(listed));
      const blobs = listed.stdout.split('\0').flatMap((entry): SizedBlob[] => {
        const [, blob, size, path] =
          /^100(?:644|755) blob ([0-9a-f]+) +(\d+)\t(.+)$/s.exec(entry) ?? [];
        return blob !== undefined &&
          size !== undefined &&
          path !== undefined &&
          areaOf(modules, path, foldCase)?.area === 'tests'
          ? [{ path, blob, size: Number(size) }]
          : [];
      });
      const print = async (stdin: string) => {
        const printed = await git(cwd, ['cat-file', '--batch'], { ...options, stdin });
        if (printed.code === 0) return { stdout: printed.stdout };
        const failure = new Error(gitFailure(printed));
        if (printed.killed === 'too-much-output') return { tooMuch: failure };
        throw failure;
      };
      const texts = new Map<string, string>();
      for (const file of await readBlobs(blobs, { partBytes: MAX_BYTES, print })) {
        if ('text' in file) texts.set(file.path, file.text);
      }
      return capOlderTests(olderTestsReaching(touched, texts, modules, { foldCase }), MAX_LISTED);
    } catch (error) {
      const why = joinedWithSemicolons(messageOf(error));
      const key = `${repo.toLowerCase()}\0${why}`;
      if (!said.has(key)) {
        said.add(key);
        say?.(`the list of older test files of ${repo} could not be built: ${why}`);
      }
      return [`the list of older test files could not be built: ${why}`];
    }
  };
};
