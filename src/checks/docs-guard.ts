// The docsOnly guard around the brewer runner: it fails an attempt whose commits change a path
// outside the base's docs part, or change a decision record it already held. The rules are
// docs/design/checks/test-map.md's.

import type { AttemptRef } from '../engine/attempt-key.ts';
import {
  type AttemptEnd,
  type AttemptStart,
  type BrewerRunner,
  leavesCode,
} from '../engine/brewer-runner.ts';
import { confirmedDocs, type Docs } from '../engine/docs-step.ts';
import type { State } from '../engine/fold.ts';
import { matchesWithDots } from '../engine/path-globs.ts';
import { ranIn } from '../engine/ran-in.ts';
import { gitWhy } from '../engine/system-map.ts';
import { messageOf } from '../platform/errors.ts';
import { attemptBranch } from '../workspace/attempt-worktrees.ts';
import { type Git, rereadingGit } from '../workspace/git.ts';
import { attemptReads, namedPaths } from './survey.ts';
import type { ReadTestMapAt } from './test-map.ts';

export interface DocsGuardOptions {
  runner: BrewerRunner;
  /** The folded state: the driver's, which has recorded the attempt's start and worktree. */
  state: () => State;
  /** Whether attempt `ref`'s brewer has the docsOnly guard. */
  docsOnly: (ref: AttemptRef) => boolean;
  mapAt: ReadTestMapAt;
  git: Git;
  /** The clone a repository's attempt worktrees are added to, where git reads the commits. */
  clone: (repo: string) => string;
  /** Default the system clock. */
  clock?: () => Date;
}

/** How long git may take to list the files an attempt's commits changed. */
const LIST_MS = 30_000;

/** Whether the docs step may make the change `status` to `path`. */
const allowed = (docs: Docs | undefined, status: string, path: string): boolean => {
  if (docs === undefined || docs === 'none') return false;
  // A change of mind is a new record: one the folder holds is never changed.
  if (docs.decisions !== undefined && path.startsWith(`${docs.decisions}/`)) return status === 'A';
  return docs.pages.some(({ paths }) => paths.some((glob) => matchesWithDots(path, glob)));
};

export function docsGuarded(options: DocsGuardOptions): BrewerRunner {
  const { runner, state, docsOnly, mapAt, git, clone, clock = () => new Date() } = options;
  // The attempts whose commits it is reading.
  const reads = attemptReads(clock);

  /** `end`, or how the guard ends the attempt instead. */
  const after = async (
    ref: AttemptRef,
    end: AttemptEnd,
    signal: AbortSignal,
  ): Promise<AttemptEnd> => {
    if (!leavesCode(end.ending)) return end;
    const batch = state().batches.get(ref.batchId);
    const step = batch?.steps.get(ref.stepId);
    const current = step?.attempts.get(ref.attempt);
    // A resumed attempt commits on the branch of the attempt whose session it continues.
    const ran = step === undefined || current === undefined ? undefined : ranIn(step, current);
    // Without a worktree the attempt committed nothing.
    if (batch === undefined || ran === undefined) return end;
    const { repo, commit } = ran.worktree;
    const unreadable = (why: string): AttemptEnd => ({
      ...end,
      ending: {
        kind: 'blocked',
        blockerKind: 'environment',
        summary: `the guard docsOnly cannot read the commits of step ${ref.stepId}: ${why}`,
      },
    });
    const tip = `refs/heads/${attemptBranch({ ...ref, attempt: ran.attempt })}`;
    // Without renames, a moved file is its old path's deletion and its new path's addition.
    const args = ['diff', '--name-status', '-z', '--no-renames', commit, tip];
    let listed: Awaited<ReturnType<Git>>;
    let docs: Docs | undefined;
    try {
      listed = await rereadingGit(git)(clone(repo), args, { timeoutMs: LIST_MS, signal });
      docs = await confirmedDocs(batch, repo, mapAt, signal);
    } catch (error) {
      return unreadable(messageOf(error));
    }
    if (signal.aborted) return { ...end, ending: { kind: 'cancelled' } };
    if (listed.code !== 0) return unreadable(gitWhy(listed));
    const fields = listed.stdout.split('\0');
    const refused: string[] = [];
    for (let at = 0; at + 1 < fields.length; at += 2) {
      const [status = '', path = ''] = [fields[at], fields[at + 1]];
      if (!allowed(docs, status, path)) refused.push(path);
    }
    if (refused.length === 0) return end;
    const reason = `the guard docsOnly: the attempt changed ${namedPaths(refused)}; it may change the pages of the test map's docs part and add new decision records only`;
    // Another attempt starts afresh at the task tree.
    return { ...end, ending: { kind: 'failed', retryable: true, reason } };
  };

  return {
    start: (attempt: AttemptStart) => {
      const { ref } = attempt;
      if (!docsOnly(ref)) return runner.start(attempt);
      const stop = new AbortController();
      const running = runner.start(attempt);
      const ended = running.ended.then((end) =>
        reads.read(ref, () => after(ref, end, stop.signal)),
      );
      return {
        ended,
        stop: () => {
          stop.abort();
          running.stop();
        },
      };
    },
    progress: (ref) => runner.progress(ref) ?? reads.progress(ref),
  };
}
