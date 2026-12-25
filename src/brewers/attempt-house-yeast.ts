// The house-yeast rules of an attempt: the Brewery's, and the repository's read with git in the
// clone at the start of its change; and for a cropper, those of every repository at its base.

import { areaOf, effectiveMap } from '../checks/test-map.ts';
import type { BaseRule, UnreadLayer } from '../engine/learnings.ts';
import { MAX_INPUT_BYTES, type StepBrewer } from '../engine/recipe-files.ts';
import { messageOf } from '../platform/errors.ts';
import { foldsCase } from '../platform/paths.ts';
import { GAUGE, NIP } from '../schemas/out-doc.ts';
import { blobTexts } from '../workspace/git-blobs.ts';
import type { AttemptPlansOptions } from './attempt-plans-options.ts';
import { type createCloneReads, endedFields } from './clone-reads.ts';
import {
  activeRules,
  breweryRules,
  changedFilesZ,
  defaultEverywhereTokens,
  type PickedRules,
  pickRules,
  type RuleSource,
  ruleBlobs,
} from './house-yeast.ts';

type HouseYeast = NonNullable<AttemptPlansOptions['houseYeast']>;

/** As much as git may print listing the base's files. */
export const MAX_LISTING_BYTES = 16 * 1024 * 1024;

/** The paths the order is expected to touch. */
export type ExpectedPaths = () => readonly string[];

/** A worktree of a repository, at the commit it holds. */
type Tree = { repo: string; commit: string };

/**
 * Which rules of the changed `files` a step of `stepLenses` gets. With a `cap`, those of every file,
 * whatever lens they name; with no lens, the step writes the change, so it follows every lens's.
 */
const changeOf = (files: readonly string[], stepLenses: readonly string[], cap?: number) => {
  if (cap !== undefined) return { files: [], everyLens: true, cap };
  return stepLenses.length === 0 ? { files, everyLens: true } : { files, lenses: stepLenses };
};

type CloneRead = ReturnType<ReturnType<typeof createCloneReads>['gitIn']>;

/** How the line that says the rules of `repo` were not read starts, before why. */
export const rulesNotRead = (repo: string): string =>
  `the house-yeast rules of ${repo} were not read`;

/** The commit `ref` names, read with `read`. */
export const commitOf = async (read: CloneRead, ref: string): Promise<string> =>
  (await read(['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`])).trim();

/** The rule files of `.foedrum/house-yeast/` at commit `at`, read with `read`. */
export const rulesAt = async (read: CloneRead, why: string, at: string): Promise<RuleSource[]> => {
  const blobs = ruleBlobs(await read(['ls-tree', '-z', at, '--', '.foedrum/house-yeast/']));
  if (blobs.length === 0) return [];
  const batch = await read(['cat-file', '--batch'], {
    stdin: `${blobs.map(({ blob }) => blob).join('\n')}\n`,
    // One byte past the limit, and kept when git is stopped there, so the check below says so.
    maxOutputBytes: MAX_INPUT_BYTES + 1,
    keepCut: true,
  });
  // The rules are one input's worth of text, as a file input is.
  if (Buffer.byteLength(batch, 'utf8') > MAX_INPUT_BYTES) {
    throw new Error(`${why}: they are larger than ${MAX_INPUT_BYTES} bytes`);
  }
  try {
    return blobTexts(blobs, batch);
  } catch (error) {
    throw new Error(`${why}: ${messageOf(error)}`);
  }
};

export function createHouseYeastReads(
  {
    gitIn,
    remembered,
    fileStatuses,
  }: Pick<ReturnType<typeof createCloneReads>, 'gitIn' | 'remembered' | 'fileStatuses'>,
  { testMapAt, platform }: Pick<AttemptPlansOptions, 'testMapAt' | 'platform'> = {},
) {
  /**
   * The files a change to `touched` is expected to hold: those paths, and the test files commit `at`
   * has in the test areas of the modules they fall in, or of every module when they fall in none.
   * Without a test map that can be read, the paths alone.
   */
  const expectedFiles = async (
    repo: string,
    at: string,
    touched: readonly string[],
    read: ReturnType<typeof gitIn>,
  ): Promise<readonly string[]> => {
    const map = await testMapAt?.(repo, at);
    if (map?.kind !== 'map') return touched;
    const foldCase = foldsCase(platform);
    const modules = effectiveMap(map.map, undefined, { atBase: [], deleted: [] }, foldCase);
    const placeOf = (path: string) => areaOf(modules, path, foldCase);
    const named = new Set(touched.flatMap((path) => placeOf(path)?.module ?? []));
    const listed = await read(['ls-tree', '-r', '-z', '--name-only', '--full-tree', at], {
      maxOutputBytes: MAX_LISTING_BYTES,
    });
    const tests = endedFields(listed).filter((path) => {
      const place = placeOf(path);
      return place?.area === 'tests' && (named.size === 0 || named.has(place.module));
    });
    return [...touched, ...tests];
  };

  /**
   * The house-yeast rules for an attempt with `stepLenses` in `repo`, whose change runs from
   * `since` to `head`: the Brewery's, and the repository's, from the Brewery or with git in the
   * clone at `since`, so the batch's own commits never add or remove one. The files the change
   * touched are read in the clone too; with no `since`, it touched none, and the rules are read at
   * `head`. A `cap` takes only the rules of every file, so it reads no changed files. While git
   * lists no change and `expected` is given, the rules are chosen for the files the change is
   * expected to hold.
   */
  const houseYeastFor = async (
    repo: string,
    since: string | undefined,
    head: string,
    stepLenses: readonly string[],
    houseYeast: HouseYeast,
    cap?: number,
    expected?: ExpectedPaths,
  ): Promise<PickedRules> => {
    const keptIn = houseYeast.keptIn(repo);
    const fromBrewery = breweryRules(houseYeast.files, repo, keptIn);
    const why = rulesNotRead(repo);
    const read = gitIn(repo, why);
    const at = since ?? head;
    // A Taster of a plan reads no change, at the commit its worktree holds.
    const changed =
      cap !== undefined || at === head
        ? { stdout: '', cut: false }
        : await fileStatuses(repo, at, head, why);
    // A rule picked from part of the files would leave the others without theirs, unsaid.
    if (changed.cut) throw new Error(`${why}: git was stopped listing the files changed`);
    const repository =
      keptIn === 'brewery'
        ? fromBrewery.repository
        : await remembered(repo, [at], 'rules', () => rulesAt(read, why, at));
    // git's listing, not the files left of it: a change that only deletes files has begun too.
    const files =
      changed.stdout === '' && expected !== undefined
        ? await expectedFiles(repo, at, expected(), read)
        : changedFilesZ(changed.stdout);
    const change = changeOf(files, stepLenses, cap);
    return pickRules({ brewery: fromBrewery.brewery, repository }, change);
  };

  /**
   * The rules the step of `found` gets: with a worktree `own`, those `houseYeastFor` reads for its
   * change since `sinceOf(own)`; with none, the Brewery layer's rules of every file. Undefined when
   * the step reads none, or the driver gives none. Only a step that writes tests is given rules by
   * the paths `expected` names: docs/design/house-yeast.md.
   */
  const stepRulesFor = async (
    { brewer, houseYeastTokens = defaultEverywhereTokens }: StepBrewer,
    own: Tree | undefined,
    sinceOf: (own: Tree) => string | undefined,
    stepLenses: readonly string[],
    houseYeast: HouseYeast | undefined,
    expected?: ExpectedPaths,
  ): Promise<PickedRules | undefined> => {
    if (!brewer.houseYeast || houseYeast === undefined) return undefined;
    const cap = brewer.houseYeast === 'everywhere' ? houseYeastTokens : undefined;
    const { schema } = brewer.output;
    const writesTests = cap === undefined && (schema === GAUGE || schema === NIP);
    return own === undefined
      ? pickRules(breweryRules(houseYeast.files, '', 'repo'), changeOf([], stepLenses, cap))
      : houseYeastFor(
          own.repo,
          sinceOf(own),
          own.commit,
          stepLenses,
          houseYeast,
          cap,
          writesTests ? expected : undefined,
        );
  };

  /**
   * The active rules of each repository that keeps its own, read with git in its clone at the commit
   * of `at`, and the repositories whose rules could not be read.
   */
  const repositoryLayers = async (
    repositories: readonly { repo: string; at: string | undefined }[],
  ): Promise<{ rules: BaseRule[]; unread: UnreadLayer[] }> => {
    const rules: BaseRule[] = [];
    const unread: UnreadLayer[] = [];
    for (const { repo, at } of repositories) {
      const why = rulesNotRead(repo);
      try {
        if (at === undefined) throw new Error(`${why}: no base commit was recorded`);
        const read = gitIn(repo, why);
        const commit = await commitOf(read, at);
        const files = await remembered(repo, [commit], 'rules', () => rulesAt(read, why, commit));
        rules.push(...activeRules(repo, files));
      } catch (error) {
        unread.push({ layer: repo, why: messageOf(error) });
      }
    }
    return { rules, unread };
  };

  return { houseYeastFor, stepRulesFor, repositoryLayers };
}
