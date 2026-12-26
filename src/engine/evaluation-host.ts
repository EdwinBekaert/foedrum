// What the Brewery does when a person says `evaluate` to the stop of a mixed change:
// reads the old and the new text of the batch's text files, opens the evaluation issue and takes the
// text off the batch's branch, and later tells whether the order still waits for that issue. The
// batch's state, the code host and the clone are injected.

import { assertAttemptBranch } from '../workspace/branch-restore-git.ts';
import { effectMarker } from './claim-effects.ts';
import { breweryIssueOf } from './claim-order-of.ts';
import { latestBatch } from './claim-orders.ts';
import type { CommandLog } from './command-log.ts';
import { effectKey } from './effect-key.ts';
import { Changes, changesKey, evaluateKey } from './evaluate-effects.ts';
import {
  type EvaluationHost,
  evaluateText,
  evaluationHolds,
  type TextChange,
} from './evaluate-text.ts';
import { batchEnded, type State } from './fold.ts';
import { type Blocker, same } from './issue-claims.ts';
import type { PullRequestRepository } from './pull-request-actions.ts';
import { repositoryOf } from './repository-of.ts';
import type { SubIssues } from './sub-issues.ts';
import { taskTreeStart } from './task-tree.ts';

/** The commit the text files go back in, which the batch's pull request then holds. */
const RESTORED = 'Put the text a model reads back as the base has it, for its evaluation';

/** The commit that undoes it once the evaluation ended without a merge. */
const KEPT =
  'Put the text a model reads back as the batch wrote it: its evaluation ended without a merge';

/**
 * Whether the latest batch of the Brewery issue `issue` ended with no merge: cancelled, or its
 * pull request closed. Its issue then stays open, since only a merge closes it.
 */
const endedUnmerged = (state: State, issue: number): boolean => {
  // A claimed issue of the same number is another repository's, not this Brewery issue.
  const latest = latestBatch(state.batches.values(), issue, undefined);
  if (latest === undefined || !batchEnded(latest)) return false;
  const { lane, pullRequestEnds } = latest;
  // Ended and not on tap is cancelled.
  return (
    lane.kind !== 'on_tap' || lane.pullRequests.every((url) => pullRequestEnds?.[url] === 'closed')
  );
};

/** What the scan of `batchId`'s task tree at `revision` recorded, before any restore. */
const scannedChanges = (state: State, batchId: string, revision: string) =>
  Changes.parse(state.effects.get(effectKey.encode(changesKey(batchId, revision))));

export interface EvaluationHostOptions {
  /** The folded state of the Brewery's store. */
  state: () => State;
  repositories: readonly PullRequestRepository[];
  /** The Brewery's own issues. */
  issues: SubIssues;
  log: Pick<CommandLog, 'issue'>;
  /** The Brewery, `owner/name`: its issues are the order's and the evaluation issue's. */
  brewery: string;
  /** The issues the Brewery issue `issue` is blocked by, in any repository, open or closed. */
  blockers: (issue: number, signal?: AbortSignal) => Promise<readonly Blocker[]>;
  /** Puts `paths` of the task tree at `revision` in `repo` back as the commit `base` has them. */
  restore: (
    repo: string,
    revision: string,
    base: string,
    paths: readonly string[],
    message: string,
    signal?: AbortSignal,
  ) => Promise<void>;
  now: () => Date;
  /** The recipe of the evaluation issue: foedrum.jsonc's evaluationRecipe, else split-batch. */
  recipe?: string;
}

export const evaluationHost = (options: EvaluationHostOptions): EvaluationHost => {
  const { repositories, brewery, issues, log, blockers, restore, now, recipe } = options;
  /** What `batchId` brewed and which Brewery issue its order is. */
  const of = (batchId: string) => {
    const state = options.state();
    const batch = state.batches.get(batchId);
    if (batch === undefined) throw new Error(`batch ${batchId} was never ordered`);
    const repository = repositoryOf(state, batchId, repositories);
    const original = breweryIssueOf(state, batch);
    if (original === undefined) {
      throw new Error(`batch ${batchId} has no Brewery issue to hold its order by`);
    }
    const revision = taskTreeStart(batch, repository);
    return { state, repository, revision, original, orderedAt: batch.orderedAt };
  };
  return {
    run: async ({ batchId, textFiles, wait }, signal) => {
      const { state, repository, revision, original, orderedAt } = of(batchId);
      // Before the issue goes out: a task tree that is no attempt branch can never take the restore.
      assertAttemptBranch(revision);
      const { since, commit } = scannedChanges(state, batchId, revision);
      const textAt = async (at: string, path: string): Promise<string | undefined> => {
        const file = await repository.push.fileAt(at, path, signal);
        if (file !== undefined && 'unread' in file) {
          throw new Error(`${path} cannot be read at ${at}: ${file.unread}`);
        }
        return file?.text;
      };
      const changes: TextChange[] = [];
      for (const path of textFiles) {
        // A file the batch deleted has no new text.
        changes.push({
          path,
          old: await textAt(since, path),
          new: (await textAt(commit, path)) ?? '',
        });
      }
      const { issue } = await evaluateText(
        {
          issues,
          restore: (paths, restoring) =>
            restore(repository.repo, revision, since, paths, RESTORED, restoring),
          log,
          now,
        },
        {
          original,
          marker: effectMarker(effectKey.encode(evaluateKey(batchId, revision))),
          orderedAt,
          changes,
          wait,
          repo: repository.repo,
          recipe,
        },
        signal,
      );
      return { issue: issue.number };
    },
    open: async (batchId, issue, signal) => {
      const { state, repository, revision, original } = of(batchId);
      if (endedUnmerged(state, issue)) {
        // The tip the handover read, before its restore.
        const { commit } = scannedChanges(state, batchId, revision);
        return (textFiles, keeping) =>
          restore(repository.repo, revision, commit, textFiles, KEPT, keeping);
      }
      // An issue of that number in another repository is no blocker of this one.
      const own = (await blockers(original, signal)).filter(({ repo }) => same(repo, brewery));
      return evaluationHolds(own, issue);
    },
  };
};
