// The test map: where each module of a target repository has its code, its tests and its reports.
// The base's map governs every module it lists; a batch's map may only add. Repository content, so
// untrusted input. The rules are docs/design/checks/test-map.md's.

import { type Dir, existsSync, opendirSync } from 'node:fs';
import { join } from 'node:path';
import type { AttemptRef } from '../engine/attempt-key.ts';
import type { Batch } from '../engine/fold.ts';
import { matchesWithDots } from '../engine/path-globs.ts';
import type { Asked } from '../engine/recipes.ts';
import { joinedWithSemicolons, lastLine, messageOf } from '../platform/errors.ts';
import { pathInside } from '../platform/paths.ts';
import { realPath } from '../platform/real-path.ts';
import { readJsonc } from '../schemas/read.ts';
import { isCommitSha } from '../schemas/store.ts';
import { type TestKind, TestMap, type TestMapModule } from '../schemas/test-map.ts';
import { type Git, type GitResult, rereadingGit } from '../workspace/git.ts';
import { inWorktree } from '../workspace/worktree-git.ts';

/** Where a target repository keeps its test map. */
export const TEST_MAP_PATH = '.foedrum/test-map.jsonc';

/** A test map as it was read: none, the map, or why it could not be. */
export type MapRead =
  { kind: 'none' } | { kind: 'map'; map: TestMap } | { kind: 'unreadable'; reason: string };

/** Reads the text of a test map: a syntax or schema error is a reason, never no map. */
export const readTestMap = (text: string): MapRead => {
  const read = readJsonc(text, TestMap);
  return read.valid
    ? { kind: 'map', map: read.value }
    : { kind: 'unreadable', reason: joinedWithSemicolons(read.reason) };
};

/** Where the Brewery keeps the map of `repo`, from its root, for `testMap: "brewery"`. */
export const breweryMapPath = (repo: string): string => `test-maps/${repo.toLowerCase()}.jsonc`;

/** Why a recipe that proves its tests red cannot brew in `repo`, which has no test map. */
export const needsTestMap = (recipe: string, repo: string, keptIn: 'repo' | 'brewery'): string => {
  const needs = `recipe ${recipe} proves its tests red, which needs a test map of ${repo}`;
  return keptIn === 'brewery'
    ? `${needs}: the Brewery keeps it and has none, so add ${breweryMapPath(repo)} to the Brewery`
    : `${needs}: commit ${TEST_MAP_PATH} to ${repo}, or add a survey step to the recipe`;
};

export interface TestMapSources {
  git: Git;
  /** The clone of a repository, where git reads its commits. */
  clone: (repo: string) => string;
  /** Where a repository's map is kept: in it, or in the Brewery. */
  keptIn: (repo: string) => 'repo' | 'brewery';
  /** The text of the Brewery's map of a repository, or undefined when it has none. */
  brewery: (repo: string) => string | undefined;
}

/** The test map of a repository at a commit. */
export type ReadTestMapAt = (
  repo: string,
  commit: string,
  signal?: AbortSignal,
) => Promise<MapRead>;

/**
 * The commit a test-first batch's start refusal reads `repo`'s test map at: where `ref`'s own
 * worktree started, so a retry reads a map committed to the base since. Undefined once an attempt
 * there succeeded: the red proof and the guard then name a missing map.
 */
export const refusalCommit = (batch: Batch, ref: AttemptRef, repo: string): string | undefined => {
  const start = batch.starts?.[repo.toLowerCase()];
  if (start === undefined || start.succeeded) return undefined;
  const attempt = batch.steps.get(ref.stepId)?.attempts.get(ref.attempt);
  const own = attempt?.phase === 'scheduled' ? undefined : attempt?.worktree;
  return own !== undefined && own.repo.toLowerCase() === repo.toLowerCase()
    ? own.commit
    : start.commit;
};

export interface StartRefusalSources {
  /** The batch of an attempt, or undefined when the state has none. */
  batch: (batchId: string) => Batch | undefined;
  /** What a batch asks the recipes and checks with. */
  asked?: (batchId: string) => Asked;
  /** The step id of a recipe's red proof, or undefined when it has none. */
  redProof: (recipe: string, asked?: Asked) => string | undefined;
  /** The step id of a recipe's survey check, or undefined when it has none. */
  survey: (recipe: string, asked?: Asked) => string | undefined;
  /** Why a recipe skips a step for a batch, or undefined when it runs it. */
  skip: (recipe: string, batch: Batch, stepId: string, asked?: Asked) => string | undefined;
  /** The repository a batch's attempts work in; throws when the batch names none it can find. */
  repository: (batchId: string) => string;
  /** Where a repository's map is kept: in it, or in the Brewery. */
  keptIn: (repo: string) => 'repo' | 'brewery';
  /** Whether the Brewery has a map of a repository. */
  breweryHasMap: (repo: string) => boolean;
  mapAt: ReadTestMapAt;
}

/**
 * Why an attempt of a test-first batch may not start, as the step runner's `refuse` takes it: a
 * batch whose red proof would run needs a test map from the start, or a survey that proposes one,
 * so no brewer spends tokens on a batch that cannot prove its tests red.
 */
export const startRefusal =
  (sources: StartRefusalSources) =>
  (ref: AttemptRef): string | undefined | Promise<string | undefined> => {
    const batch = sources.batch(ref.batchId);
    const name = batch?.recipe?.name;
    if (batch === undefined || name === undefined) return undefined;
    const asked = sources.asked?.(ref.batchId);
    const proof = sources.redProof(name, asked);
    if (proof === undefined || sources.skip(name, batch, proof, asked) !== undefined) {
      return undefined;
    }
    let repo: string;
    try {
      repo = sources.repository(ref.batchId);
    } catch {
      // The driver fails the attempt with the reason when it makes its worktree.
      return undefined;
    }
    // A survey cannot write the Brewery: its map is there from the start, or never.
    if (sources.keptIn(repo) === 'brewery') {
      return sources.breweryHasMap(repo) ? undefined : needsTestMap(name, repo, 'brewery');
    }
    // A repository that keeps its test map has its survey propose one.
    const survey = sources.survey(name, asked);
    if (survey !== undefined && sources.skip(name, batch, survey, asked) === undefined) {
      return undefined;
    }
    // A map that cannot be read is the red proof's to name.
    const at = refusalCommit(batch, ref, repo);
    if (at === undefined) return undefined;
    return sources
      .mapAt(repo, at)
      .then((read) => (read.kind === 'none' ? needsTestMap(name, repo, 'repo') : undefined));
  };

/** A map is a few modules' places: far less than this. */
const MAX_MAP_BYTES = 1024 * 1024;

/** How long one git read of the map may take. */
const MAP_READ_MS = 10_000;

/** Why git failed: the last line it wrote on stderr, or how it ended. */
const gitFailedWhy = (result: GitResult): string =>
  lastLine(result.stderr) ?? `git exited with ${result.code ?? result.killed ?? 'no code'}`;

/** Why git could not read the map. */
const gitFailed = (result: GitResult): MapRead =>
  result.killed === 'too-much-output'
    ? { kind: 'unreadable', reason: `it is larger than ${MAX_MAP_BYTES} bytes` }
    : { kind: 'unreadable', reason: `git could not read it: ${gitFailedWhy(result)}` };

/** How many full commits' maps a reader keeps; the oldest read goes first. */
const MEMO_ENTRIES = 64;

/**
 * Reads a repository's test map at a commit, from where it is kept. A read at a full commit is kept,
 * since its tree cannot change; two reads in flight at once each ask git.
 */
export const testMaps = ({ git: once, clone, keptIn, brewery }: TestMapSources): ReadTestMapAt => {
  const git = rereadingGit(once);
  const memo = new Map<string, MapRead>();
  const readAt = async (repo: string, commit: string, signal?: AbortSignal): Promise<MapRead> => {
    const cwd = clone(repo);
    const options = {
      timeoutMs: MAP_READ_MS,
      maxOutputBytes: MAX_MAP_BYTES,
      ...(signal === undefined ? {} : { signal }),
    };
    const listed = await git(cwd, ['ls-tree', '-z', commit, '--', TEST_MAP_PATH], options);
    if (listed.code !== 0) return gitFailed(listed);
    const entry = listed.stdout.split('\0').find((line) => line !== '');
    if (entry === undefined) return { kind: 'none' };
    const [, blob] = /^100(?:644|755) blob ([0-9a-f]+)\t/.exec(entry) ?? [];
    if (blob === undefined) {
      return { kind: 'unreadable', reason: `${TEST_MAP_PATH} is not a regular file` };
    }
    const read = await git(cwd, ['cat-file', 'blob', blob], options);
    return read.code === 0 ? readTestMap(read.stdout) : gitFailed(read);
  };
  return async (repo, commit, signal) => {
    if (keptIn(repo) === 'brewery') {
      const text = brewery(repo);
      return text === undefined ? { kind: 'none' } : readTestMap(text);
    }
    if (!isCommitSha(commit)) return readAt(repo, commit, signal);
    // The driver matches a repository without regard to case.
    const key = `${repo.toLowerCase()}\0${commit}`;
    const known = memo.get(key);
    if (known !== undefined) return known;
    const read = await readAt(repo, commit, signal);
    if (read.kind !== 'unreadable') {
      if (memo.size >= MEMO_ENTRIES) memo.delete(memo.keys().next().value as string);
      memo.set(key, read);
    }
    return read;
  };
};

/** A module of the effective map, and whether only the batch's map lists it. */
export interface EffectiveModule {
  module: TestMapModule;
  added: boolean;
}

/** The globs of a module's separate tests: a test project is every file in its folder. */
export const testGlobs = ({ tests }: TestMapModule): string[] =>
  'paths' in tests
    ? tests.paths
    : 'projects' in tests
      ? tests.projects.map(({ path }) => `${path}/**`)
      : [];

/** A glob segment that holds a wildcard. */
const WILDCARD = /[*?[{]/;

/**
 * The folders a module's test and code globs start with before their first wildcard, outermost
 * first: `py/tests/**` gives `py` and `py/tests`, where a runner may write its relative paths from.
 */
export const moduleFolders = (module: TestMapModule): string[] => {
  const folders = new Set<string>();
  for (const glob of [...testGlobs(module), ...module.code]) {
    const segments = glob.split('/');
    for (let at = 1; at < segments.length && !WILDCARD.test(segments[at - 1] ?? ''); at++) {
      folders.add(segments.slice(0, at).join('/'));
    }
  }
  return [...folders];
};

/** Whether `glob` matches `path`, in either case where the file system does not tell case apart. */
const matches = (path: string, glob: string, foldCase: boolean): boolean =>
  foldCase ? matchesWithDots(path.toLowerCase(), glob.toLowerCase()) : matchesWithDots(path, glob);

const inAreas = (module: TestMapModule, path: string, foldCase: boolean): boolean =>
  [...module.code, ...testGlobs(module)].some((glob) => matches(path, glob, foldCase));

/**
 * The effective map of a step: the base's modules, then those only the batch's map adds. A base
 * module drops out only when the batch deleted every file the base had under its areas.
 */
export const effectiveMap = (
  base: TestMap | undefined,
  batch: TestMap | undefined,
  files: { atBase: readonly string[]; deleted: readonly string[] },
  foldCase: boolean,
): EffectiveModule[] => {
  const key = (path: string): string => (foldCase ? path.toLowerCase() : path);
  const deleted = new Set(files.deleted.map(key));
  const kept = (module: TestMapModule): boolean => {
    const had = files.atBase.filter((path) => inAreas(module, path, foldCase));
    return had.length === 0 || !had.every((path) => deleted.has(key(path)));
  };
  const baseModules = base?.modules ?? [];
  // A module the base lists by its name is the base's, as the base lists it, or gone.
  const listed = new Set(baseModules.map(({ name }) => name));
  return [
    ...baseModules.filter(kept).map((module) => ({ module, added: false })),
    ...(batch?.modules ?? [])
      .filter(({ name }) => !listed.has(name))
      .map((module) => ({ module, added: true })),
  ];
};

/** The module and area that read `path`: the base's modules first, a module's tests before its code. */
export const areaOf = (
  modules: readonly EffectiveModule[],
  path: string,
  foldCase: boolean,
): { module: string; area: 'code' | 'tests' } | undefined => {
  for (const { module } of modules) {
    if (testGlobs(module).some((glob) => matches(path, glob, foldCase))) {
      return { module: module.name, area: 'tests' };
    }
    if (module.code.some((glob) => matches(path, glob, foldCase))) {
      return { module: module.name, area: 'code' };
    }
  }
  return undefined;
};

/**
 * The part of `path` below the root of the test area that holds it, so a folder above the area
 * (`packages/fixtures/tests/add.py`) is no folder of it.
 */
export const belowTestArea = (
  modules: readonly EffectiveModule[],
  path: string,
  foldCase: boolean,
): string => {
  const glob = modules
    .flatMap(({ module }) => testGlobs(module))
    .find((each) => matches(path, each, foldCase));
  const folders = (glob ?? '').split('/');
  while (WILDCARD.test(folders.at(-1) ?? '')) folders.pop();
  const root = folders.join('/');
  const segments = path.split('/');
  for (let at = 1; root !== '' && at < segments.length; at++) {
    if (matches(segments.slice(0, at).join('/'), root, foldCase))
      return segments.slice(at).join('/');
  }
  return path;
};

/** A kind of tests the effective map lists, with the changed test files its globs match. */
export interface KindFiles {
  kind: string;
  coverage: TestKind['coverage'];
  files: string[];
}

/** Each kind of tests the modules list, with the files among `paths` its globs match. */
export const kindFiles = (
  modules: readonly EffectiveModule[],
  paths: readonly string[],
  foldCase: boolean,
): KindFiles[] =>
  modules.flatMap(({ module }) =>
    (module.kinds ?? []).map(({ kind, coverage, paths: globs }) => ({
      kind,
      coverage,
      files: paths.filter((path) => globs.some((glob) => matches(path, glob, foldCase))),
    })),
  );

/** The modules only the batch's map lists, with `coverage: none`, for the status comment. */
export const addedUnmeasured = (base: MapRead, batch: MapRead): string[] => {
  if (batch.kind !== 'map' || base.kind === 'unreadable') return [];
  const modules = effectiveMap(
    base.kind === 'map' ? base.map : undefined,
    batch.map,
    { atBase: [], deleted: [] },
    false,
  );
  return modules
    .filter(({ module, added }) => added && module.coverage === 'none')
    .map(({ module }) => module.name);
};

/** The most paths a report's folder pattern may match. */
const MAX_REPORT_PATHS = 64;

/**
 * Whether `name` matches `segment`, whose only wildcard is `*`. No regular expression, so a segment
 * a batch's map wrote is matched in time linear in its length.
 */
const matchesSegment = (name: string, segment: string): boolean => {
  const [first = '', ...rest] = segment.split('*');
  const last = rest.pop();
  if (last === undefined) return name === first;
  if (!name.startsWith(first) || name.length < first.length + last.length) return false;
  let at = first.length;
  const end = name.length - last.length;
  for (const part of rest) {
    const found = name.indexOf(part, at);
    if (found < 0 || found + part.length > end) return false;
    at = found + part.length;
  }
  return name.endsWith(last);
};

/** The files or folders a report pattern names inside the worktree `root`, or why it is refused. */
export const reportPaths = (
  pattern: string,
  root: string,
): { paths: string[] } | { refused: string } => {
  let found = [root];
  for (const segment of pattern.split('/')) {
    const next: string[] = [];
    for (const folder of found) {
      if (!segment.includes('*')) {
        if (existsSync(join(folder, segment))) next.push(join(folder, segment));
        continue;
      }
      let dir: Dir;
      try {
        dir = opendirSync(folder);
      } catch {
        // A file, or a folder that cannot be listed, holds no report.
        continue;
      }
      try {
        // Read one entry at a time, so a folder of many entries is refused once the count passes.
        for (let entry = dir.readSync(); entry !== null; entry = dir.readSync()) {
          if (!matchesSegment(entry.name, segment)) continue;
          next.push(join(folder, entry.name));
          if (next.length > MAX_REPORT_PATHS) {
            return { refused: `${pattern} matches more than ${MAX_REPORT_PATHS} paths` };
          }
        }
      } finally {
        dir.closeSync();
      }
    }
    found = next;
  }
  try {
    const inside = realPath(root);
    if (found.some((path) => pathInside(inside, realPath(path)) === undefined)) {
      return { refused: `${pattern} leads out of the worktree` };
    }
  } catch (error) {
    return { refused: `${pattern} cannot be resolved: ${messageOf(error)}` };
  }
  return { paths: found };
};

/**
 * Why a report pattern a map names is never cleared, or undefined: one that names git's own files,
 * or a lone `*` that names every top folder of the worktree. A batch's map is a brewer's to write.
 */
export const unclearable = (pattern: string): string | undefined => {
  const segments = pattern.split('/');
  if (segments.some((segment) => segment.toLowerCase() === '.git')) {
    return `${pattern} is git's own, never a report`;
  }
  if (segments.length === 1 && pattern.includes('*')) {
    return `${pattern} names every top folder of the worktree`;
  }
  return undefined;
};

/**
 * Clears every file or folder the report patterns name in the worktree `root`, before a run, so a
 * report an earlier run left never stands for this one's; why not, or undefined.
 */
export const clearReportPaths = async (
  patterns: readonly string[],
  root: string,
  find: typeof reportPaths,
  clear: (path: string, root: string) => void | Promise<void>,
): Promise<string | undefined> => {
  for (const pattern of patterns) {
    const found = find(pattern, root);
    if ('refused' in found) return found.refused;
    for (const path of found.paths) {
      try {
        await clear(path, root);
      } catch (error) {
        return `${pattern} cannot be cleared: ${messageOf(error)}`;
      }
    }
  }
  return undefined;
};

/** A repository's sensitive paths with its test map's, when the repository keeps it. */
export const sensitivePathsOf = (repository: {
  sensitivePaths?: readonly string[];
  testMap?: 'repo' | 'brewery';
}): string[] => [
  ...(repository.sensitivePaths ?? []),
  ...(repository.testMap === 'brewery' ? [] : [TEST_MAP_PATH]),
];

/** How a test map's manifests compare with the files its `derivedFrom.globs` match in a worktree. */
export type ManifestFreshness =
  | { kind: 'fresh' }
  | { kind: 'stale'; added: string[]; removed: string[] }
  | { kind: 'unread'; reason: string };

/** Compares `map`'s manifests with the files of the worktree `worktree` at its checked-out tip. */
export type ReadManifestFreshness = (
  worktree: string,
  map: TestMap,
  signal?: AbortSignal,
) => Promise<ManifestFreshness>;

/**
 * The globs as git's pathspecs, after `--` so none is an option, with `glob` magic so `**` and `*`
 * read as the map's globs do, and a glob that starts with `:` is a path.
 */
const pathspecs = (globs: readonly string[]): string[] => [
  '--',
  ...globs.map((glob) => `:(glob)${glob}`),
];

/** How long git may take to list a map's manifests, or the paths a change touched. */
const LIST_MS = 30_000;

const listed = (stdout: string): string[] => stdout.split('\0').filter((path) => path !== '');

/** `git ls-files` of the map's globs in the worktree, compared as sets with `derivedFrom.paths`. */
export const manifestFreshness =
  (git: Git): ReadManifestFreshness =>
  async (worktree, map, signal) => {
    const { globs, paths } = map.derivedFrom;
    const options = { timeoutMs: LIST_MS, ...(signal === undefined ? {} : { signal }) };
    const result = await git(worktree, ['ls-files', '-z', ...pathspecs(globs)], options);
    if (result.code !== 0) return { kind: 'unread', reason: gitFailedWhy(result) };
    const now = listed(result.stdout);
    const found = new Set(now);
    const recorded = new Set(paths);
    const added = now.filter((path) => !recorded.has(path));
    const removed = paths.filter((path) => !found.has(path));
    return added.length === 0 && removed.length === 0
      ? { kind: 'fresh' }
      : { kind: 'stale', added, removed };
  };

/**
 * `manifestFreshness` of an attempt's worktree, read through its record under the clone of its
 * repository; unread when the clone has no record of it.
 */
export const worktreeManifests =
  (git: Git, clone: (repo: string) => string) =>
  async (
    { repo, path }: { repo: string; path: string },
    map: TestMap,
    signal?: AbortSignal,
  ): Promise<ManifestFreshness> => {
    try {
      return await manifestFreshness(inWorktree({ git, clone: clone(repo) }))(path, map, signal);
    } catch (error) {
      return { kind: 'unread', reason: messageOf(error) };
    }
  };

/** The paths matching `globs` that the commits from `from` to `to` changed, or why git could not. */
export const touchedPaths =
  (git: Git, clone: (repo: string) => string) =>
  async (
    repo: string,
    from: string,
    to: string,
    globs: readonly string[],
    signal?: AbortSignal,
  ): Promise<{ paths: string[] } | { unread: string }> => {
    const options = { timeoutMs: LIST_MS, ...(signal === undefined ? {} : { signal }) };
    const args = ['diff', '--name-only', '-z', '--no-renames', from, to, ...pathspecs(globs)];
    const result = await git(clone(repo), args, options);
    return result.code === 0 ? { paths: listed(result.stdout) } : { unread: gitFailedWhy(result) };
  };

/** Whether `path`, a report the run wrote, lies at or under the report pattern `pattern`. */
export const reportUnder = (path: string, pattern: string): boolean => {
  const parts = path.split('/');
  const segments = pattern.split('/');
  return (
    parts.length >= segments.length &&
    segments.every((segment, at) => matchesSegment(parts[at] ?? '', segment))
  );
};
