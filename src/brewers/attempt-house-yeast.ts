// The house-yeast rules of an attempt: the Brewery's, and the repository's read with git in the
// clone at the start of its change.

import { MAX_INPUT_BYTES, type StepBrewer } from '../engine/recipe-files.ts';
import { messageOf } from '../platform/errors.ts';
import { blobTexts } from '../workspace/git-blobs.ts';
import type { AttemptPlansOptions } from './attempt-plans-options.ts';
import type { createCloneReads } from './clone-reads.ts';
import {
  breweryRules,
  changedFilesZ,
  defaultEverywhereTokens,
  type PickedRules,
  pickRules,
  type RuleSource,
  ruleBlobs,
} from './house-yeast.ts';

type HouseYeast = NonNullable<AttemptPlansOptions['houseYeast']>;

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

export function createHouseYeastReads({
  gitIn,
  remembered,
}: Pick<ReturnType<typeof createCloneReads>, 'gitIn' | 'remembered'>) {
  /**
   * The house-yeast rules for an attempt with `stepLenses` in `repo`, whose change runs from
   * `since` to `head`: the Brewery's, and the repository's, from the Brewery or with git in the
   * clone at `since`, so the batch's own commits never add or remove one. The files the change
   * touched are read in the clone too; with no `since`, it touched none, and the rules are read at
   * `head`. A `cap` takes only the rules of every file, so it reads no changed files.
   */
  const houseYeastFor = async (
    repo: string,
    since: string | undefined,
    head: string,
    stepLenses: readonly string[],
    houseYeast: HouseYeast,
    cap?: number,
  ): Promise<PickedRules> => {
    const keptIn = houseYeast.keptIn(repo);
    const fromBrewery = breweryRules(houseYeast.files, repo, keptIn);
    const why = `the house-yeast rules of ${repo} were not read`;
    const read = gitIn(repo, why);
    const at = since ?? head;
    // A Taster of a plan reads no change, at the commit its worktree holds.
    const changed =
      cap !== undefined || at === head
        ? ''
        : await remembered(repo, [at, head], 'files', () =>
            read([
              '-c',
              'core.quotePath=false',
              'diff',
              '--name-status',
              '-z',
              '--no-color',
              '--no-ext-diff',
              at,
              head,
            ]),
          );
    const repository =
      keptIn === 'brewery'
        ? fromBrewery.repository
        : await remembered(repo, [at], 'rules', () => rulesAt(read, why, at));
    const change = changeOf(changedFilesZ(changed), stepLenses, cap);
    return pickRules({ brewery: fromBrewery.brewery, repository }, change);
  };

  /** The rule files of `.foedrum/house-yeast/` at commit `at`, read with `read`. */
  const rulesAt = async (
    read: ReturnType<typeof gitIn>,
    why: string,
    at: string,
  ): Promise<RuleSource[]> => {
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

  /**
   * The rules the step of `found` gets: with a worktree `own`, those `houseYeastFor` reads for its
   * change since `sinceOf(own)`; with none, the Brewery layer's rules of every file. Undefined when
   * the step reads none, or the driver gives none.
   */
  const stepRulesFor = async (
    { brewer, houseYeastTokens = defaultEverywhereTokens }: StepBrewer,
    own: Tree | undefined,
    sinceOf: (own: Tree) => string | undefined,
    stepLenses: readonly string[],
    houseYeast: HouseYeast | undefined,
  ): Promise<PickedRules | undefined> => {
    if (!brewer.houseYeast || houseYeast === undefined) return undefined;
    const cap = brewer.houseYeast === 'everywhere' ? houseYeastTokens : undefined;
    return own === undefined
      ? pickRules(breweryRules(houseYeast.files, '', 'repo'), changeOf([], stepLenses, cap))
      : houseYeastFor(own.repo, sinceOf(own), own.commit, stepLenses, houseYeast, cap);
  };

  return { houseYeastFor, stepRulesFor };
}
