// A repository whose own files do not load: the one question its new orders wait on, and what an
// answer to it holds (docs/design/engine/invariants.md).

import type { BrokenFile, ReplacedFile, StuckReason } from '../schemas/events.ts';
import type { Batch, Replaced, State } from './fold.ts';
import type { Asked, Recipes } from './recipes.ts';
import { ownRepoOf } from './repository-of.ts';
import { askedFor, type Repositories, withReplaced } from './shelf.ts';
import { sameRepo } from './task-tree.ts';

/** What the stop asks, which `foedrum answer` and a reply on the Brewery issue answer. */
export const BROKEN_QUESTION =
  'What do the new orders of this repository do about its broken files?';

export type BrokenReason = Extract<StuckReason, { kind: 'broken_project' }>;

/** Each broken file a stop names, by its path, then what is wrong that names none of them. */
export const brokenNames = ({
  files,
  rest = [],
}: Pick<BrokenReason, 'files' | 'rest'>): string[] => [...files.map(({ path }) => path), ...rest];

const hasInstead = (file: BrokenFile): file is BrokenFile & ReplacedFile =>
  file.instead !== undefined;

/** Whether each broken file has another version and nothing else is wrong, so one answer fits all. */
export const replaceable = ({
  files,
  rest,
  more,
}: Pick<BrokenReason, 'files' | 'rest' | 'more'>): boolean =>
  files.length > 0 && rest === undefined && more === 0 && files.every(hasInstead);

const replacedOf = (files: readonly BrokenFile[]): ReplacedFile[] =>
  files.filter(hasInstead).map(({ path, instead }) => ({ path, instead }));

/** The batch that asks about the files of `repo` now, when one does. */
export const askerOf = (state: State, repo: string): Batch | undefined =>
  [...state.batches.values()].find(
    ({ lane }) =>
      lane.kind === 'stuck' &&
      lane.reason.kind === 'broken_project' &&
      sameRepo(lane.reason.repo, repo),
  );

/**
 * The files the kept answer replaces of those `asked` names: only while they are the files it was
 * given for, and it named every one that is broken now.
 */
export function replacementFor(
  state: Pick<State, 'replacements'>,
  recipes: Pick<Recipes, 'broken'>,
  asked: Asked,
): Replaced | undefined {
  const broken = recipes.broken?.(asked);
  if (broken === undefined || asked.repo === undefined) return undefined;
  const held = state.replacements?.get(asked.repo.toLowerCase());
  if (held?.digest !== broken.digest || !replaceable(broken)) return undefined;
  return broken.files.every(({ path }) => held.paths.has(path))
    ? { files: replacedOf(broken.files), via: held.via }
    : undefined;
}

/**
 * `asked` for a choice not made yet: with what the kept answer replaces now, which the choice
 * records, and nothing an earlier choice replaced.
 */
export const askedWithAnswer = (
  state: Pick<State, 'replacements'>,
  recipes: Pick<Recipes, 'broken'>,
  { replaced: _, ...asked }: Asked,
): Asked => withReplaced(asked, replacementFor(state, recipes, asked));

/**
 * The batch whose question the Ordered batch `batchId` waits for, when it waits for one. A guest
 * tasting reads nothing of the repository, so it waits for none.
 */
export const waitsForAsker = (
  state: State,
  batchId: string,
  repositories: Repositories = [],
): Batch | undefined => {
  const batch = state.batches.get(batchId);
  if (batch?.lane.kind !== 'ordered' || batch.claimedPullRequest !== undefined) return undefined;
  const { repo } = askedFor(repositories, ownRepoOf(state, batchId));
  return repo === undefined ? undefined : askerOf(state, repo);
};
