// Rack, the cleanup recipe's actions: archive the finished batches, delete old archive folders and
// old temporary files. The engine runs them itself, through the ledger, as it runs the
// openPullRequest action; no brewer, no model (docs/design/recipes/defaults.md).

import { AttemptEffectKey, ISSUE_LEDGER } from '../schemas/store.ts';
import { z } from '../schemas/zod.ts';
import { deleteOldFiles, NODE_FILES, type TemporaryFilesIo } from '../workspace/old-files.ts';
import { openFollowedPullRequests } from './approved-plan.ts';
import type { AttemptRef } from './attempt-key.ts';
import { closeStillDue } from './brewery-closes.ts';
import { breweryIssueOf } from './claim-order-of.ts';
import { claimStandingOf } from './claim-orders.ts';
import type { Ending } from './decide.ts';
import type { DriverActions } from './driver.ts';
import { effectKey } from './effect-key.ts';
import { handovers } from './evaluate-effects.ts';
import type { EventStore } from './event-store.ts';
import { type Batch, batchEnded, type State } from './fold.ts';
import { PILOT_EFFECT } from './pilot-actions.ts';
import type { ProofShelf } from './proof.ts';
import { type RecipeAction, type Recipes, recipeOf } from './recipes.ts';
import { askedOf, type Repositories, recipesFor } from './shelf.ts';
import { STOCKTAKE_EFFECT } from './stocktake-actions.ts';
import { TASTING_DAYS } from './tasting-suggestions.ts';

/** The archive on the state branch, as rack moves batches into it and deletes its old folders. */
export interface ArchiveShelf {
  /**
   * Moves `batches/<id>/` of each of `batchIds` to `archive/<date>/<id>/`, and so the folder of any
   * batch that is not `known`, which a forget left before a crash; one already moved is left as it is.
   */
  shelve(
    batchIds: readonly string[],
    date: string,
    known: (batchId: string) => boolean,
  ): Promise<void>;
  /** The dates of the folders `archive/<date>/`. */
  dates(): Promise<string[]>;
  /** Deletes the folders `archive/<date>/` of `dates`. */
  drop(dates: readonly string[]): Promise<void>;
}

export interface RackActionsOptions {
  /** The Brewery's repository, `owner/name`, where its issues are. */
  brewery: string;
  recipes: Recipes;
  repositories?: Repositories | undefined;
  /** The folded state, as it is after a forget. */
  state(): State;
  store: Pick<EventStore, 'forget'>;
  shelf: ArchiveShelf;
  /** The Lab tech's proof branch, whose folders go with the archive's. */
  proof: ProofShelf;
  /** Whether an issue is open, closed or gone, read once per issue in each run. */
  issueState(
    repo: string,
    issue: number,
    signal?: AbortSignal,
  ): Promise<'open' | 'closed' | 'gone'>;
  /** The Brewery's `.foedrum/tmp` folder. */
  temporary: string;
  /** The file system calls the delete of temporary files makes; default node's. */
  files?: TemporaryFilesIo;
  clock(): Date;
}

const DAY_MS = 86_400_000;
/** How many groups, or how long since the last, before the read ones are forgotten. */
const CHUNK = 25;
const CHUNK_MS = 20_000;

/** A group's batch ids, as one key. */
const named = (group: readonly Batch[]): string => group.map(({ id }) => id).join(' ');

/** The effect of each of rack's actions, one per attempt. */
const EFFECTS: Partial<Record<RecipeAction, string>> = {
  archive: 'rack.archive',
  deleteArchives: 'rack.delete-archives',
  deleteTemporary: 'rack.delete-temporary',
};

/** The recipe the attempt `ref` was scheduled under, as its batch asks it. */
const scheduledRecipe = (
  state: State,
  recipes: Recipes,
  ref: AttemptRef,
  repositories: Repositories | undefined,
) => recipeOf(state, recipes, ref, askedOf(state, ref.batchId, repositories));

/**
 * Whether `batch` is finished, as far as its events say: ended with its status comment showing it,
 * or on tap with no followed pull request still open; with no close still due, and a claim released.
 */
const finished = (
  state: State,
  batch: Batch,
  recipes: Recipes,
  repositories: Repositories | undefined,
): boolean => {
  const { lane } = batch;
  const ended = batchEnded(batch)
    ? batch.endShown === true
    : // The log records no shown end for a learning batch, whose lane lists no pull request.
      lane.kind === 'on_tap' && openFollowedPullRequests(batch).length === 0;
  const bound = recipesFor(recipes, state, batch.id, repositories);
  if (!ended || closeStillDue(state, batch, bound)) return false;
  return batch.repo === undefined || claimStandingOf(state, batch, batch.repo) === 'released';
};

/** The issues of a batch that must be closed before it goes: its Brewery issue, and a claimed one. */
const issuesOf = (state: State, batch: Batch, brewery: string): [string, number][] => {
  const order = breweryIssueOf(state, batch);
  const issues: [string, number][] = [];
  if (order !== undefined) issues.push([brewery, order]);
  if (batch.repo !== undefined) issues.push([batch.repo, batch.issue]);
  return issues;
};

/** The latest deadline any attempt of the batch was scheduled with, as epoch milliseconds. */
const lastDeadline = (batch: Batch): number =>
  Math.max(
    -Infinity,
    ...[...batch.steps.values()].flatMap(({ attempts }) =>
      [...attempts.values()].map(({ deadlineAt }) => Date.parse(deadlineAt)),
    ),
  );

/**
 * The batches that go together, in the state's order: every batch of an issue, a split order
 * with its sub-orders', and a batch with the batches of the evaluation issue it handed over. Only a
 * group whose batches are all finished is listed, and only once its newest attempt's deadline is
 * `TASTING_DAYS` days old, so the tasting suggestions read that many days of attempts. Never the
 * group that holds a repository's kept answer about its broken files: a forget would drop it.
 */
export const finishedGroups = (
  state: State,
  now: Date,
  recipes: Recipes,
  repositories?: Repositories,
): Batch[][] => {
  const root = new Map<string, string>();
  const find = (id: string): string => {
    const up = root.get(id) ?? id;
    return up === id ? id : find(up);
  };
  const join = (a: string, b: string): void => {
    const [x, y] = [find(a), find(b)];
    if (x !== y) root.set(y, x);
  };
  const byIssue = new Map<string, string>();
  for (const batch of state.batches.values()) {
    const issue = `${batch.repo?.toLowerCase() ?? ''}#${batch.issue}`;
    join(byIssue.get(issue) ?? batch.id, batch.id);
    byIssue.set(issue, find(batch.id));
    if (batch.parentBatchId !== undefined) join(batch.parentBatchId, batch.id);
  }
  // The batch that handed its text to an evaluation issue goes with the evaluation issue's batches:
  // its `evaluate` effect is how `ownRepoOf` finds the repository of an evaluation batch.
  for (const { batchId, issue } of handovers(state)) {
    const evaluation = byIssue.get(`#${issue}`);
    if (evaluation !== undefined) join(evaluation, batchId);
  }
  const groups = new Map<string, Batch[]>();
  for (const batch of state.batches.values()) {
    const key = find(batch.id);
    groups.set(key, [...(groups.get(key) ?? []), batch]);
  }
  const until = now.getTime() - TASTING_DAYS * DAY_MS;
  const answers = new Set([...(state.replacements?.values() ?? [])].map((each) => each.batchId));
  return [...groups.values()].filter(
    (group) =>
      group.every(
        (batch) => !answers.has(batch.id) && finished(state, batch, recipes, repositories),
      ) && Math.max(...group.map(lastDeadline)) <= until,
  );
};

/** Rack's actions, for the driver: one effect per attempt, which does the step's work. */
export const rackActions = (options: RackActionsOptions): DriverActions => {
  const { brewery, recipes, state, store, shelf, proof, issueState, temporary, clock } = options;
  const { files = NODE_FILES, repositories } = options;

  const olderThanOf = (ref: AttemptRef): number => {
    const olderThan = scheduledRecipe(state(), recipes, ref, repositories)?.olderThan(ref.stepId);
    if (olderThan === undefined) throw new Error(`step ${ref.stepId} has no olderThan`);
    return olderThan;
  };

  /** Archives every finished group whose issues are all closed; the ids it archived. */
  const archive = async (signal?: AbortSignal): Promise<string[]> => {
    const before = state();
    const reads = new Map<string, Promise<'open' | 'closed' | 'gone'>>();
    const closed = async ([repo, issue]: [string, number]): Promise<boolean> => {
      const key = `${repo.toLowerCase()}#${issue}`;
      const read = reads.get(key) ?? issueState(repo, issue, signal);
      reads.set(key, read);
      return (await read) !== 'open';
    };
    const ids: string[] = [];
    // The groups read closed and not forgotten yet, and since when.
    let read: Batch[][] = [];
    let since = clock().getTime();
    // Checked again with no await before the forget: a batch may have joined a group meanwhile.
    // Rows first, then the folders: a crash between them leaves a folder the next run moves.
    const forgetRead = (): void => {
      const groups = finishedGroups(state(), clock(), recipes, repositories);
      const now = new Set(groups.map((group) => named(group)));
      const gone = read
        .filter((group) => now.has(named(group)))
        .flatMap((g) => g.map(({ id }) => id));
      if (gone.length > 0) store.forget(gone);
      ids.push(...gone);
      read = [];
      since = clock().getTime();
    };
    try {
      for (const group of finishedGroups(before, clock(), recipes, repositories)) {
        const issues = group.flatMap((batch) => issuesOf(before, batch, brewery));
        let all = true;
        for (const issue of issues) all = all && (await closed(issue));
        if (!all) continue;
        read.push(group);
        // In chunks, so each forget and fold serves many groups, and a run cut off by its deadline
        // still gets further.
        if (read.length >= CHUNK || clock().getTime() - since >= CHUNK_MS) forgetRead();
      }
    } finally {
      forgetRead();
    }
    const date = clock().toISOString().slice(0, 10);
    // Asked under the state branch's writer lock: a batch ordered meanwhile is known, and stays. So
    // does the ledger of the commands on issues, which a rebuild reads only from `batches/`.
    await shelf.shelve(
      ids,
      date,
      (batchId) => batchId === ISSUE_LEDGER || state().batches.has(batchId),
    );
    return ids;
  };

  /** Deletes the archive's folders whose last day ended more than `olderThan` ago. */
  const deleteArchives = async (ref: AttemptRef): Promise<string[]> => {
    const until = clock().getTime() - olderThanOf(ref);
    const old = (await shelf.dates())
      .filter((date) => Date.parse(`${date}T00:00:00Z`) + DAY_MS <= until)
      .sort();
    if (old.length > 0) {
      // The proof first: its batches are found in the archive folders, and a crash between the two
      // leaves both for the next run.
      await proof.drop(old);
      await shelf.drop(old);
    }
    return old;
  };

  const due = (current: State, ref: AttemptRef): AttemptEffectKey[] => {
    const action = scheduledRecipe(current, recipes, ref, repositories)?.action(ref.stepId);
    const effect = action === undefined ? undefined : EFFECTS[action];
    return effect === undefined ? [] : [{ ...ref, effect }];
  };

  return {
    due,
    target: {
      // Each is done again as it is, so none is looked for.
      find: async () => undefined,
      apply: async (key, signal) => {
        const { batchId, stepId, attempt, effect } = AttemptEffectKey.parse(effectKey.decode(key));
        const ref = { batchId, stepId, attempt };
        switch (effect) {
          case EFFECTS.archive:
            return { archived: await archive(signal) };
          case EFFECTS.deleteArchives:
            return { deleted: await deleteArchives(ref) };
          case EFFECTS.deleteTemporary:
            return deleteOldFiles(files, temporary, clock().getTime() - olderThanOf(ref));
          default:
            throw new Error(`No rack effect ${key}`);
        }
      },
    },
    // What its effect did is its attempt's output; an action has no out doc.
    ending: (current, ref): Ending => {
      const [key] = due(current, ref);
      const result = key === undefined ? undefined : current.effects.get(effectKey.encode(key));
      return { kind: 'succeeded', output: z.json().parse(result ?? {}) };
    },
  };
};

/** Two actions as one: each attempt goes to the action `of` picks, each effect to `targetOf`'s. */
const routed = (
  of: (state: State, ref: AttemptRef) => DriverActions,
  targetOf: (key: string) => DriverActions['target'],
): DriverActions => ({
  due: (state, ref) => of(state, ref).due(state, ref),
  ending: (state, ref) => of(state, ref).ending(state, ref),
  target: {
    find: (key, signal) => targetOf(key).find(key, signal),
    apply: (key, signal) => targetOf(key).apply(key, signal),
  },
});

/**
 * `own` beside `others`: an attempt of an `action` step goes to `own`, with the effects it called
 * for, whose names `effects` matches, and every other attempt and effect to `others`.
 */
const beside = (
  recipes: Recipes,
  action: RecipeAction,
  effects: RegExp,
  own: DriverActions,
  others: DriverActions,
  repositories: Repositories | undefined,
): DriverActions =>
  routed(
    (state, ref) =>
      scheduledRecipe(state, recipes, ref, repositories)?.action(ref.stepId) === action
        ? own
        : others,
    (key) => (effects.test(effectKey.decode(key).effect) ? own.target : others.target),
  );

// The learning action's effects name their repository (`push:<repo>`), or count their read of the
// bases (`bases:1`); no other action's does.
const LEARNING_EFFECT = /^(?:bases|commit|push|pull_request):/;

/** The writeLearnings action beside `others`, the actions the driver had before it. */
export const withLearning = (
  recipes: Recipes,
  learning: DriverActions,
  others: DriverActions,
  repositories?: Repositories,
): DriverActions =>
  beside(recipes, 'writeLearnings', LEARNING_EFFECT, learning, others, repositories);

/** The writeReport action beside `others`. */
export const withStocktake = (
  recipes: Recipes,
  stocktake: DriverActions,
  others: DriverActions,
  repositories?: Repositories,
): DriverActions =>
  beside(recipes, 'writeReport', STOCKTAKE_EFFECT, stocktake, others, repositories);

/** The writeFindings action beside `others`. */
export const withPilot = (
  recipes: Recipes,
  pilot: DriverActions,
  others: DriverActions,
  repositories?: Repositories,
): DriverActions => beside(recipes, 'writeFindings', PILOT_EFFECT, pilot, others, repositories);

/**
 * The openPullRequest action and rack's together, for the driver: each attempt goes to the one its
 * step is, and each effect to the one that called for it.
 */
export const withRack = (
  recipes: Recipes,
  openPullRequest: DriverActions,
  rack: DriverActions,
  repositories?: Repositories,
): DriverActions => {
  return routed(
    (state, ref) =>
      scheduledRecipe(state, recipes, ref, repositories)?.action(ref.stepId) === 'openPullRequest'
        ? openPullRequest
        : rack,
    (key) =>
      Object.values(EFFECTS).includes(effectKey.decode(key).effect)
        ? rack.target
        : openPullRequest.target,
  );
};
