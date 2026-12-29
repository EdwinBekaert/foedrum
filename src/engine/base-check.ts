// The check of the Brewery's open pull requests when their base moves: each intake pass merges a
// pull request's head with a base tip that moved since its last check, records what it found, and
// posts a new conflict or failure on the pull request (docs/design/intake/open-pull-requests.md).

import { type GravityReading, pullRequestOf } from '../schemas/events.ts';
import { MAX_CONFLICTS } from '../schemas/store.ts';
import { mergeResults } from './base-merge.ts';
import { checkOf } from './check-of.ts';
import { commentId, effectMarker, type IssueMarks, markedComment } from './claim-effects.ts';
import { fenceAround } from './code-fence.ts';
import type { CommandLog } from './command-log.ts';
import type { DriverEffects } from './driver.ts';
import { effectKey } from './effect-key.ts';
import type { EffectTarget } from './effects.ts';
import { approvedFix } from './fixes.ts';
import { type BaseCheck, type Batch, baseChecksOn, type State } from './fold.ts';
import type { MergedCheckDue } from './merged-checks.ts';
import { latestPush, openOf, pushedByBatch } from './pull-request.ts';
import { pullRequestRoute, pullRequestWhy, sentBackFrom } from './pull-request-fix.ts';
import { personsDraft } from './ready-for-review.ts';
import { type Recipes, skippedByWhen } from './recipes.ts';
import { repositoryOf } from './repository-of.ts';
import { type Repositories, recipesFor } from './shelf.ts';
import { plain, readingText, roundsText } from './status-comment.ts';

/** What a merge-tree of a pull request's head and its base's tip came to. */
export type MergeTreeResult = { kind: 'clean' } | { kind: 'conflicts'; files: string[] };

/** A repository whose open pull requests are checked against its base. */
export interface BaseCheckRepository {
  repo: string;
  /** The branch the pull requests go into, as the remote names it (`main`). */
  base: string;
  /** The commit the remote's `base` points at now (`BranchPush.baseTip`). */
  tip(base: string, signal?: AbortSignal): Promise<string>;
  /**
   * How `head` and `tip`, both full shas, merge. The clone has them, else `head` is that of the
   * pull request numbered `pullRequest`, which is fetched first.
   */
  mergeTree(
    head: string,
    tip: string,
    signal?: AbortSignal,
    pullRequest?: number,
  ): Promise<MergeTreeResult>;
  /**
   * The commit the remote's bottle branch `branch` points at now (`BranchPush.remoteTip`), or
   * `undefined` when it has no such branch.
   */
  branchTip(branch: string, signal?: AbortSignal): Promise<string | undefined>;
  /**
   * The run of the checks on the merged tree: whether `batch` has checks to run, and the hand-off
   * of a clean merge, which the pass then does not record. `isDraft` says whether the pull request
   * `url` is a draft on the code host, asked only of a draft a person holds (`personsDraft`).
   */
  checks?: {
    wants(batch: Batch): boolean;
    due(due: MergedCheckDue): void;
    isDraft?(url: string, signal?: AbortSignal): Promise<boolean>;
  };
}

export interface BaseCheckOptions {
  log: CommandLog;
  repositories: readonly BaseCheckRepository[];
  clock: () => Date;
  /** What it could not do: a tip it could not read, a merge-tree that failed, a refused record. */
  failed: (what: string, error: unknown) => void;
}

/**
 * The tip the pull request `url` of `batch` was last checked against on `head`, the latest push's:
 * its latest check of that head, else the base the batch's latest merge read; `undefined` when
 * neither is recorded.
 */
const lastTip = (state: State, batch: Batch, url: string, head: string): string | undefined => {
  const checked = baseChecksOn(batch, url, head).at(-1);
  if (checked !== undefined) return checked.tip;
  return mergeResults(state, batch.id).at(-1)?.merge.base;
};

const recordCheck = (
  { log, clock, failed }: BaseCheckOptions,
  batchId: string,
  pullRequest: string,
  branch: string,
  { tip, head }: { tip: string; head: string },
  found: { conflicts?: string[]; branchMoved?: string },
): void => {
  const event = {
    type: 'pull_request.base_checked',
    batchId,
    pullRequest,
    branch,
    tip,
    head,
    ...found,
  } as const;
  const decision = log.issue({ kind: 'record', event }, clock());
  if (decision.kind === 'refused') {
    failed(`recording the check of ${pullRequest}`, new Error(decision.reason));
  }
};

/** What a check records of `merged`: the files it conflicts in, when it does. */
const conflictsOf = (merged: MergeTreeResult): { conflicts?: string[] } => {
  const files = merged.kind === 'conflicts' ? merged.files.slice(0, MAX_CONFLICTS) : [];
  return files.length === 0 ? {} : { conflicts: files };
};

/** `repositories` for one pass, each of which reads its base's tip once for all who ask. */
export const readingTipsOnce = (
  repositories: readonly BaseCheckRepository[],
): BaseCheckRepository[] =>
  repositories.map((repository) => {
    let tip: Promise<string> | undefined;
    return {
      ...repository,
      tip: (base, signal) => {
        tip ??= repository.tip(base, signal);
        return tip;
      },
    };
  });

/** The repository `batchId` writes in; `undefined` without a base check, so nothing checks it. */
const checkedRepository = (
  state: State,
  batchId: string,
  repositories: readonly BaseCheckRepository[],
): BaseCheckRepository | undefined => {
  try {
    return repositoryOf(state, batchId, repositories);
  } catch {
    return undefined;
  }
};

/**
 * Merges `head`, which someone else pushed to the pull request `pullRequest` of `batch`, with its
 * base's tip, once for each tip, and records what it found, so a conflict holds it back whatever
 * its verdict. Nothing of the head runs. A head the bottle branch does not hold is left alone:
 * nothing shows that someone pushed it.
 */
export const checkHandHead = async (
  options: BaseCheckOptions,
  { batch, pullRequest, head }: { batch: Batch; pullRequest: string; head: string },
  signal: AbortSignal,
): Promise<void> => {
  const repository = checkedRepository(options.log.state(), batch.id, options.repositories);
  if (repository === undefined) return;
  const { base } = repository;
  try {
    const tip = await repository.tip(base, signal);
    const before = batch.baseChecks?.findLast(
      (check) => check.pullRequest === pullRequest && check.head === head,
    );
    if (before?.tip === tip) return;
    const branch = latestPush(options.log.state(), batch.id)?.branch;
    if (branch === undefined || (await repository.branchTip(branch, signal)) !== head) return;
    const { number } = pullRequestOf(pullRequest);
    const merged = await repository.mergeTree(head, tip, signal, number);
    if (signal.aborted) return;
    recordCheck(options, batch.id, pullRequest, base, { tip, head }, conflictsOf(merged));
  } catch (error) {
    options.failed(`merging ${pullRequest} with ${base}`, error);
  }
};

/** One pass: checks every open pull request whose base moved, and records each check. */
export const checkBases = async (options: BaseCheckOptions, signal: AbortSignal): Promise<void> => {
  const { log, repositories, failed } = options;
  // Each base's tip once per pass; `undefined` when it could not be read.
  const tips = new Map<BaseCheckRepository, string | undefined>();
  const tipOf = async (repository: BaseCheckRepository): Promise<string | undefined> => {
    if (tips.has(repository)) return tips.get(repository);
    let tip: string | undefined;
    try {
      tip = await repository.tip(repository.base, signal);
    } catch (error) {
      failed(`reading the tip of ${repository.base} in ${repository.repo}`, error);
    }
    tips.set(repository, tip);
    return tip;
  };
  for (const batchId of [...log.state().batches.keys()]) {
    if (signal.aborted) return;
    // Each batch as the log has it now: other writers append beside the pass.
    const state = log.state();
    const batch = state.batches.get(batchId);
    const open = batch === undefined ? undefined : openOf(state, batch);
    if (batch === undefined || open === undefined) continue;
    const repository = checkedRepository(state, batch.id, repositories);
    if (repository === undefined) continue;
    const tip = await tipOf(repository);
    if (tip === undefined || signal.aborted) continue;
    if (lastTip(state, batch, open.url, open.head) === tip) continue;
    // A bottle branch someone else pushed to holds what Foedrum never read: recorded once, and
    // checked no more.
    let branchTip: string | undefined;
    try {
      branchTip = await repository.branchTip(open.branch, signal);
    } catch (error) {
      failed(`reading the tip of ${open.branch} in ${repository.repo}`, error);
      continue;
    }
    // Gone: the pull request is closing, and its end is recorded next pass.
    if (branchTip === undefined || signal.aborted) continue;
    if (branchTip !== open.head) {
      // A small fix pushed beside this pass is the batch's own: the next pass reads it.
      if (approvedFix(log.state(), batchId, branchTip)) continue;
      recordCheck(
        options,
        batch.id,
        open.url,
        repository.base,
        { tip, head: open.head },
        { branchMoved: branchTip },
      );
      continue;
    }
    let merged: MergeTreeResult;
    try {
      merged = await repository.mergeTree(open.head, tip, signal);
    } catch (error) {
      failed(`merging ${open.url} with ${repository.base} at ${tip}`, error);
      continue;
    }
    // A pass given up at its deadline records nothing more.
    if (signal.aborted) return;
    // A clean merge with checks to run is the merged-check run's to record, except while a person
    // holds its pull request as a draft: that one is neither run nor recorded, so the
    // pass that finds it ready hands it on. A draft Foedrum made is run, which can clear it.
    if (merged.kind === 'clean' && repository.checks?.wants(batch) === true) {
      const { checks } = repository;
      try {
        if (personsDraft(state, batch.id) && (await checks.isDraft?.(open.url, signal)) === true) {
          continue;
        }
      } catch (error) {
        failed(`reading whether ${open.url} is a draft`, error);
        continue;
      }
      checks.due({
        batchId: batch.id,
        pullRequest: open.url,
        branch: repository.base,
        tip,
        head: open.head,
        checked: batch.baseChecks?.filter((check) => check.pullRequest === open.url).length ?? 0,
      });
      continue;
    }
    recordCheck(
      options,
      batch.id,
      open.url,
      repository.base,
      { tip, head: open.head },
      conflictsOf(merged),
    );
  }
};

/**
 * The checks of `batch` that post a comment, each with its number from 1: a conflict of a pull
 * request whose check before it was clean, or none, or conflicted in other files.
 */
export const conflictPosts = (batch: Batch): { n: number; check: BaseCheck }[] => {
  const posts: { n: number; check: BaseCheck }[] = [];
  // The files of each pull request's check before, as one text; '' when it was clean.
  const before = new Map<string, string>();
  for (const check of batch.baseChecks ?? []) {
    const files = [...(check.conflicts ?? [])].sort().join('\0');
    if (files !== '' && before.get(check.pullRequest) !== files) {
      posts.push({ n: posts.length + 1, check });
    }
    before.set(check.pullRequest, files);
  }
  return posts;
};

/** A check of a pull request whose run on the merged tree failed. */
type FailedCheck = BaseCheck & { failed: GravityReading };

/**
 * The checks of `batch` whose run on the merged tree posts a comment, each with its number from 1:
 * a failure of a pull request whose check before it was clean, conflicted, unchecked, failed
 * another check, or none. A check is the one the status line names (`checkOf`).
 */
export const failurePosts = (batch: Batch): { n: number; check: FailedCheck }[] => {
  const posts: { n: number; check: FailedCheck }[] = [];
  // The check each pull request's check before failed; '' when it failed none.
  const before = new Map<string, string>();
  for (const check of batch.baseChecks ?? []) {
    const { failed } = check;
    const failing = failed === undefined ? '' : checkOf(failed);
    if (failed !== undefined && before.get(check.pullRequest) !== failing) {
      posts.push({ n: posts.length + 1, check: { ...check, failed } });
    }
    before.set(check.pullRequest, failing);
  }
  return posts;
};

const conflictKey = (batchId: string, n: number) => ({ batchId, effect: `base_conflict.${n}` });
const failureKey = (batchId: string, n: number) => ({ batchId, effect: `base_check_failed.${n}` });

/**
 * A post's comment without its marker: the batch's heading, `body`, and what the batch does: it
 * stays On tap, or with `rounds` Foedrum sends it back to `fix` it.
 */
const postText = (batchId: string, body: string[], rounds?: number, fix = 'fix'): string =>
  [
    `### Foedrum · batch \`${batchId}\``,
    ...body,
    `${rounds === undefined ? 'The batch stays On tap.' : `While its rounds last, Foedrum sends the batch back to ${fix} it, at most ${roundsText(rounds)} in all, unless a person holds or skips it. The batch's status comment says how it goes.`} Foedrum checks the commit it pushed: once someone else pushes to this branch, it checks it no more.`,
  ].join('\n\n');

/** The comment a conflict posts, without its marker. */
const conflictText = (
  batchId: string,
  { branch, tip, conflicts = [] }: BaseCheck,
  rounds: number | undefined,
): string =>
  postText(
    batchId,
    [
      `\`${branch}\` moved to \`${tip}\`, and this pull request no longer merges with it cleanly: it conflicts in`,
      conflicts.map((file) => `- ${plain(file)}`).join('\n'),
    ],
    rounds,
    'resolve',
  );

/**
 * `text` in a fenced code block whose fence is longer than any run of backticks in it, each `<!--`
 * opened as `<!- -`: a marker a check printed would let a later post be found as posted.
 */
const fenced = (text: string): string => {
  const fence = fenceAround(text);
  return `${fence}\n${text.replace(/\n$/, '').replaceAll('<!--', '<!- -')}\n${fence}`;
};

/**
 * The comment a failure on the merged tree posts, without its marker. Its tail is the one recorded,
 * already cut and with the lines that look like a secret left out (`readingOf`).
 */
const failureText = (
  batchId: string,
  { branch, tip, failed }: FailedCheck,
  rounds: number | undefined,
): string =>
  postText(
    batchId,
    [
      `\`${branch}\` moved to \`${tip}\`, and this pull request merges with it cleanly but no longer passes its checks there: on the merged tree, ${plain(readingText(failed))}.`,
      ...(failed.result === 'skipped' || failed.tail === ''
        ? []
        : ['The end of its output:', fenced(failed.tail)]),
    ],
    rounds,
  );

export interface BaseConflictEffectsOptions {
  marks: Pick<IssueMarks, 'findComment' | 'comment'>;
  /** The Brewery's recipes: a batch whose recipe has the route back is fixed. */
  recipes: Recipes;
  repositories?: Repositories | undefined;
  /** How long one effect may take; the driver's default when left out (`DriverEffects`). */
  deadlineMs?: number;
}

/**
 * The rounds the recipe of `batch` gives a pull request that failed, or that conflicts when
 * `conflict`, when it has the route back; `undefined` when it stays On tap.
 */
const fixRounds = (recipes: Recipes, batch: Batch, conflict: boolean): number | undefined => {
  const name = batch.recipe?.name;
  const recipe = name === undefined ? undefined : recipes.find(name);
  const from = recipe === undefined ? undefined : pullRequestRoute(recipe);
  if (recipe === undefined || from === undefined) return undefined;
  // A step its when skipped runs no round: the batch goes Stuck instead.
  const why = pullRequestWhy(recipe, from, conflict);
  const goto = recipe.routesTo(from, why);
  if (goto === undefined || skippedByWhen(recipe, batch, goto)) return undefined;
  return recipe.maxRounds(from, why);
};

/**
 * The comment on the pull request each post calls for, a conflict's or a failure's on the merged
 * tree, for the driver: due while the batch is on tap, or brews or is Stuck after its pull request
 * sent it back, and the pull request has no recorded end, found by its marker on the comment.
 */
export const baseConflictEffects = (options: BaseConflictEffectsOptions): DriverEffects => {
  const { marks, recipes, deadlineMs } = options;
  // The comment behind each key `due` gave; the driver asks `due` before it applies a key.
  const comments = new Map<string, { repo: string; number: number; text: string }>();
  const commentFor = (key: string) => {
    const comment = comments.get(key);
    if (comment === undefined) throw new Error(`No base conflict comment ${key} is due`);
    return comment;
  };
  const target: EffectTarget = {
    find: async (key, signal) => {
      const { repo, number } = commentFor(key);
      const id = await marks.findComment(repo, number, effectMarker(key), signal);
      return id === undefined ? undefined : { result: commentId(id) };
    },
    apply: async (key, signal) => {
      const { repo, number, text } = commentFor(key);
      return commentId(await marks.comment(repo, number, markedComment(text, key), signal));
    },
  };
  return {
    due: (state, batchId) => {
      const batch = state.batches.get(batchId);
      if (batch === undefined) return [];
      // On tap, or brewing or Stuck after a failure sent it back from the pull request: a tick that
      // sent it back before the post loses no post.
      const { kind } = batch.lane;
      const { lane } = batch;
      // Stuck on its pull request from on tap too, when no round ran.
      const stuckOn =
        lane.kind === 'stuck' && lane.reason.kind === 'pull_request_failed'
          ? [lane.reason.pullRequest]
          : [];
      const sentBack =
        kind === 'brewing' || kind === 'stuck'
          ? new Set([...sentBackFrom(batch), ...stuckOn])
          : undefined;
      if (kind !== 'on_tap' && sentBack === undefined) return [];
      const bound = recipesFor(recipes, state, batchId, options.repositories);
      // A post speaks of a head Foedrum pushed, so one someone else pushed gets none.
      const ours = conflictPosts(batch).filter(
        ({ check }) => check.head === undefined || pushedByBatch(state, batchId, check.head),
      );
      const posts = [
        ...ours.map(({ n, check }) => ({
          check,
          key: conflictKey(batchId, n),
          text: conflictText(batchId, check, fixRounds(bound, batch, true)),
        })),
        ...failurePosts(batch).map(({ n, check }) => ({
          check,
          key: failureKey(batchId, n),
          text: failureText(batchId, check, fixRounds(bound, batch, false)),
        })),
      ];
      const due = [];
      for (const { check, key, text } of posts) {
        if (batch.pullRequestEnds?.[check.pullRequest] !== undefined) continue;
        if (sentBack !== undefined && !sentBack.has(check.pullRequest)) continue;
        const encoded = effectKey.encode(key);
        if (state.effects.has(encoded)) continue;
        let where: { repo: string; number: number };
        try {
          where = pullRequestOf(check.pullRequest);
        } catch {
          continue;
        }
        comments.set(encoded, { ...where, text });
        due.push(key);
      }
      return due;
    },
    target,
    ...(deadlineMs === undefined ? {} : { deadlineMs }),
  };
};
