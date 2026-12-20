// The house-yeast rules of an attempt: the Brewery's, and the repository's read with git in the
// clone at the start of its change; and for a cropper, those of every repository at its base.

import type { BaseRule, UnreadLayer } from '../engine/learnings.ts';
import { MAX_INPUT_BYTES } from '../engine/recipe-files.ts';
import { messageOf } from '../platform/errors.ts';
import { blobTexts } from '../workspace/git-blobs.ts';
import type { AttemptPlansOptions } from './attempt-plans-options.ts';
import type { createCloneReads } from './clone-reads.ts';
import {
  activeRules,
  breweryRules,
  changedFilesZ,
  type PickedRules,
  pickRules,
  type RuleSource,
  ruleBlobs,
} from './house-yeast.ts';

export function createHouseYeastReads({
  gitIn,
  remembered,
}: Pick<ReturnType<typeof createCloneReads>, 'gitIn' | 'remembered'>) {
  /**
   * The house-yeast rules for an attempt with `stepLenses` in `repo`, whose change runs from
   * `since` to `head`: the Brewery's, and the repository's, from the Brewery or with git in the
   * clone at `since`, so the batch's own commits never add or remove one. The files the change
   * touched are read in the clone too; with no `since`, it touched none.
   */
  const houseYeastFor = async (
    repo: string,
    since: string | undefined,
    head: string,
    stepLenses: readonly string[],
    houseYeast: NonNullable<AttemptPlansOptions['houseYeast']>,
  ): Promise<PickedRules> => {
    const keptIn = houseYeast.keptIn(repo);
    const fromBrewery = breweryRules(houseYeast.files, repo, keptIn);
    // A brewer with no lens writes the change: it follows every lens's rules.
    const lens = stepLenses.length === 0 ? { everyLens: true } : { lenses: stepLenses };
    // Before an attempt recorded where the batch started, nothing changed, and no commit holds
    // the repository's own rules.
    if (since === undefined) return pickRules(fromBrewery, { files: [], ...lens });
    const why = `the house-yeast rules of ${repo} were not read`;
    const read = gitIn(repo, why);
    // A Taster of a plan reads no change, at the commit its worktree holds.
    const changed =
      since === head
        ? ''
        : await remembered(repo, [since, head], 'files', () =>
            read([
              '-c',
              'core.quotePath=false',
              'diff',
              '--name-status',
              '-z',
              '--no-color',
              '--no-ext-diff',
              since,
              head,
            ]),
          );
    const repository =
      keptIn === 'brewery'
        ? fromBrewery.repository
        : await remembered(repo, [since], 'rules', () => rulesAt(read, why, since));
    const change = { files: changedFilesZ(changed), ...lens };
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
   * The active rules of each repository that keeps its own, read with git in its clone at the commit
   * of `at`, and the repositories whose rules could not be read.
   */
  const repositoryLayers = async (
    repositories: readonly { repo: string; at: string | undefined }[],
  ): Promise<{ rules: BaseRule[]; unread: UnreadLayer[] }> => {
    const rules: BaseRule[] = [];
    const unread: UnreadLayer[] = [];
    for (const { repo, at } of repositories) {
      const why = `the house-yeast rules of ${repo} were not read`;
      try {
        if (at === undefined) throw new Error(`${why}: no base commit was recorded`);
        const read = gitIn(repo, why);
        const commit = (
          await read(['rev-parse', '--verify', '--end-of-options', `${at}^{commit}`])
        ).trim();
        const files = await remembered(repo, [commit], 'rules', () => rulesAt(read, why, commit));
        rules.push(...activeRules(repo, files));
      } catch (error) {
        unread.push({ layer: repo, why: messageOf(error) });
      }
    }
    return { rules, unread };
  };

  return { houseYeastFor, repositoryLayers };
}
