// The docsOnly guard around the brewer runner: it fails an attempt whose commits change a path
// outside the base's docs part, or change a decision record the base holds. The rules are
// docs/design/checks/test-map.md's.

import { changeStart } from '../brewers/attempt-rounds.ts';
import type { AttemptRef } from '../engine/attempt-key.ts';
import { mergedBaseOnLine } from '../engine/base-merge.ts';
import {
  type AttemptEnd,
  type AttemptStart,
  type BrewerRunner,
  leavesCode,
} from '../engine/brewer-runner.ts';
import { confirmedDocs, type DocsPart } from '../engine/docs-step.ts';
import { brewerRefOf, type State } from '../engine/fold.ts';
import { matchesWithDots } from '../engine/path-globs.ts';
import { ranIn } from '../engine/ran-in.ts';
import { gitWhy } from '../engine/system-map.ts';
import { messageOf } from '../platform/errors.ts';
import { attemptBranch } from '../workspace/attempt-worktrees.ts';
import { isAncestorIn } from '../workspace/clone-git.ts';
import { type Git, rereadingGit } from '../workspace/git.ts';
import { attemptReads, LIST_MS, namedPaths } from './survey.ts';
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

/** Whether `path` lies in the decisions folder of `docs`. */
const isRecord = (docs: DocsPart | undefined, path: string): boolean =>
  docs?.decisions !== undefined && path.startsWith(`${docs.decisions}/`);

/** Whether the docs step may make the change `status` to `path`, whoever added the file. */
const allowed = (docs: DocsPart | undefined, status: string, path: string): boolean => {
  if (docs === undefined) return false;
  // A change of mind is a new record: one the base holds is never changed.
  if (isRecord(docs, path)) return status === 'A';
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
    // An attempt with no worktree of its own commits on the branch of the one it runs in.
    const ran = step === undefined || current === undefined ? undefined : ranIn(step, current);
    // Without a worktree the attempt committed nothing.
    if (batch === undefined || ran === undefined) return end;
    const { repo, commit } = ran.worktree;
    // The batch whose change the attempt documents: a prove attempt's is its source's, since it is
    // no start of its own batch.
    const documented = state().batches.get(brewerRefOf(state(), ref).batchId) ?? batch;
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
    const cwd = clone(repo);
    const options = { timeoutMs: LIST_MS, signal };
    let listed: Awaited<ReturnType<Git>>;
    let docs: DocsPart | undefined;
    try {
      listed = await rereadingGit(git)(cwd, args, options);
      docs = await confirmedDocs(documented, repo, mapAt, signal);
    } catch (error) {
      return unreadable(messageOf(error));
    }
    if (signal.aborted) return { ...end, ending: { kind: 'cancelled' } };
    if (listed.code !== 0) return unreadable(gitWhy(listed));
    const fields = listed.stdout.split('\0');
    let refused: string[] = [];
    for (let at = 0; at + 1 < fields.length; at += 2) {
      const [status = '', path = ''] = [fields[at], fields[at + 1]];
      if (!allowed(docs, status, path)) refused.push(path);
    }
    // A record the batch itself added is on no base yet, so a mistake in it is corrected in place.
    if (refused.some((path) => isRecord(docs, path))) {
      let added: Awaited<ReturnType<Git>>;
      try {
        const base =
          (await mergedBaseOnLine(state(), documented.id, {
            head: tip,
            isAncestor: isAncestorIn(git, cwd, signal, LIST_MS),
          })) ?? changeStart(documented, repo);
        // The docs part was read where the batch started, so there is a start.
        added = await rereadingGit(git)(
          cwd,
          ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=A', base ?? commit, commit],
          options,
        );
      } catch (error) {
        return unreadable(messageOf(error));
      }
      if (signal.aborted) return { ...end, ending: { kind: 'cancelled' } };
      if (added.code !== 0) return unreadable(gitWhy(added));
      const own = new Set(added.stdout.split('\0'));
      refused = refused.filter((path) => !(isRecord(docs, path) && own.has(path)));
    }
    if (refused.length === 0) return end;
    const reason = `the guard docsOnly: the attempt changed ${namedPaths(refused)}; it may change the pages of the test map's docs part and the decision records its batch added only`;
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
