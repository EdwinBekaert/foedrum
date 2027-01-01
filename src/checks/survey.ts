// The Maltster's survey around the brewer runner: it skips the session when the test map is fresh
// or the Brewery's, and the testMapOnly guard fails an attempt that changed anything else. The
// rules are docs/design/checks/test-map.md's.

import { type AttemptRef, attemptKey } from '../engine/attempt-key.ts';
import type { AttemptEnd, AttemptStart, BrewerRunner } from '../engine/brewer-runner.ts';
import { roundRouteOf, type State } from '../engine/fold.ts';
import { ranIn } from '../engine/ran-in.ts';
import type { AttemptProgress } from '../engine/supervisor.ts';
import { lastLine } from '../platform/errors.ts';
import { type SurveyMap, surveyOf } from '../schemas/out-doc.ts';
import { attemptBranch } from '../workspace/attempt-worktrees.ts';
import { type Git, rereadingGit } from '../workspace/git.ts';
import {
  type ReadManifestFreshness,
  type ReadTestMapAt,
  TEST_MAP_PATH,
  worktreeManifests,
} from './test-map.ts';

export interface SurveyOptions {
  runner: BrewerRunner;
  /** The folded state: the driver's, which has recorded the attempt's start and worktree. */
  state: () => State;
  /** Whether attempt `ref` is a survey's: its brewer answers with the out doc schema `survey`. */
  surveys: (ref: AttemptRef) => boolean;
  /** Whether attempt `ref`'s brewer has the testMapOnly guard. */
  mapOnly: (ref: AttemptRef) => boolean;
  /** A repository's test map by commit. */
  testMap: ReadTestMapAt;
  /** Where a repository's map is kept. */
  keptIn: (repo: string) => 'repo' | 'brewery';
  /** A map's manifests against a worktree's files; default git's. */
  manifests?: ReadManifestFreshness;
  git: Git;
  /** The clone a repository's attempt worktrees are added to, where git reads the commits. */
  clone: (repo: string) => string;
  /** Default the system clock. */
  clock?: () => Date;
}

/** How long git may take to list the files commits changed. */
export const LIST_MS = 30_000;

/** The most files a guard names. */
const MOST_NAMED = 10;

/** `paths` as a guard's reason names them: the first ten, and a count of the rest. */
export const namedPaths = (paths: readonly string[]): string => {
  const more = paths.length - MOST_NAMED;
  return `${paths.slice(0, MOST_NAMED).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
};

/** The attempts a wrapper is reading for: it reports their progress, so their leases hold. */
export const attemptReads = (clock: () => Date) => {
  const reading = new Map<string, AttemptProgress>();
  return {
    read: async <T>(ref: AttemptRef, work: () => Promise<T>): Promise<T> => {
      const key = attemptKey.encode(ref);
      reading.set(key, { lastProgressAt: clock(), turnsWithoutProgress: 0 });
      try {
        return await work();
      } finally {
        reading.delete(key);
      }
    },
    progress: (ref: AttemptRef): AttemptProgress | undefined => reading.get(attemptKey.encode(ref)),
  };
};

/** A survey's end with no session: its out doc, as a brewer would have written it. */
const noSession = (map: Extract<SurveyMap, 'fresh' | 'brewery'>, summary: string): AttemptEnd => {
  const output = { status: 'done', summary, map };
  return {
    ending: { kind: 'succeeded', output },
    outDoc: `---\n${JSON.stringify(output, null, 2)}\n---\n${summary}\n`,
  };
};

const blocked = (summary: string): AttemptEnd => ({
  ending: { kind: 'blocked', blockerKind: 'environment', summary },
});

/** Why git failed: its last line on stderr, or how it ended. */
const gitFailed = (stderr: string, code: number | null): string =>
  lastLine(stderr) ?? `git exited with ${code ?? 'no code'}`;

export function surveyed(options: SurveyOptions): BrewerRunner {
  const { runner, state, surveys, mapOnly, testMap, keptIn, git, clone } = options;
  const { clock = () => new Date() } = options;
  // The attempts whose map or commits it is reading.
  const reads = attemptReads(clock);

  const worktreeOf = (ref: AttemptRef) => {
    const current = state()
      .batches.get(ref.batchId)
      ?.steps.get(ref.stepId)
      ?.attempts.get(ref.attempt);
    return current?.phase === 'started' ? current.worktree : undefined;
  };

  /** How a survey ends before its session, or undefined when the Maltster's session runs. */
  const before = async (ref: AttemptRef, signal: AbortSignal): Promise<AttemptEnd | undefined> => {
    const worktree = worktreeOf(ref);
    if (worktree === undefined) return undefined;
    const { repo } = worktree;
    // A survey cannot write the Brewery: its stale map is named, never refreshed.
    if (keptIn(repo) === 'brewery') {
      return noSession(
        'brewery',
        `The Brewery keeps the test map of ${repo}: a survey cannot write it`,
      );
    }
    // A round a route sent back holds the map that disagreed, fresh by its own manifests: the
    // Maltster's session runs, with the reason.
    const step = state().batches.get(ref.batchId)?.steps.get(ref.stepId);
    if (step !== undefined && roundRouteOf(step, ref.attempt) !== undefined) return undefined;
    const read = await testMap(repo, worktree.commit, signal);
    // No map, one that cannot be read, or one with no docs part: the Maltster proposes it.
    if (read.kind !== 'map' || read.map.docs === undefined) return undefined;
    const found = await (options.manifests?.(worktree.path, read.map, signal) ??
      worktreeManifests(git, clone)(worktree, read.map, signal));
    switch (found.kind) {
      case 'fresh':
        return noSession(
          'fresh',
          `The test map of ${repo} is fresh: its manifests are as it records them`,
        );
      case 'unread':
        return blocked(
          `the manifests of the test map of ${repo} cannot be listed: ${found.reason}`,
        );
      case 'stale':
        return undefined;
      default: {
        const unhandled: never = found;
        throw new Error(`Unhandled freshness ${JSON.stringify(unhandled)}`);
      }
    }
  };

  /** `end`, or how the guard ends the attempt instead. */
  const after = async (
    ref: AttemptRef,
    end: AttemptEnd,
    signal: AbortSignal,
  ): Promise<AttemptEnd> => {
    if (end.ending.kind !== 'succeeded') return end;
    const failed = (reason: string): AttemptEnd => ({
      ...end,
      ending: { kind: 'failed', retryable: true, reason },
    });
    // Fresh and brewery are what the engine says before a survey runs, and what skips its check.
    const map = surveys(ref) ? surveyOf(end.ending.output)?.map : undefined;
    if (map === 'fresh' || map === 'brewery') {
      return failed(
        `the survey says its map is ${map}, which only Foedrum says before a survey runs: say new or stale`,
      );
    }
    const step = state().batches.get(ref.batchId)?.steps.get(ref.stepId);
    const current = step?.attempts.get(ref.attempt);
    // An attempt with no worktree of its own commits on the branch of the one it runs in.
    const ran = step === undefined || current === undefined ? undefined : ranIn(step, current);
    if (!mapOnly(ref) || ran === undefined) return end;
    const { worktree } = ran;
    const tip = `refs/heads/${attemptBranch({ ...ref, attempt: ran.attempt })}`;
    const args = ['diff', '--name-only', '-z', '--no-renames', worktree.commit, tip];
    // A listing that times out on a busy machine is asked again before the guard blocks the batch.
    const result = await rereadingGit(git)(clone(worktree.repo), args, {
      timeoutMs: LIST_MS,
      signal,
    });
    if (signal.aborted) return { ...end, ending: { kind: 'cancelled' } };
    if (result.code !== 0) {
      const why = gitFailed(result.stderr, result.code);
      return {
        ...end,
        ending: blocked(
          `the guard testMapOnly cannot read the commits of step ${ref.stepId}: ${why}`,
        ).ending,
      };
    }
    const others = result.stdout
      .split('\0')
      .filter((path) => path !== '' && path !== TEST_MAP_PATH);
    if (others.length === 0) return end;
    // Another attempt starts afresh at the task tree.
    return failed(
      `the guard testMapOnly: the attempt changed ${namedPaths(others)}; it may change ${TEST_MAP_PATH} only`,
    );
  };

  return {
    start: (attempt: AttemptStart) => {
      const { ref } = attempt;
      if (!surveys(ref) && !mapOnly(ref)) return runner.start(attempt);
      const stop = new AbortController();
      let running: ReturnType<BrewerRunner['start']> | undefined;
      const ended = (async (): Promise<AttemptEnd> => {
        const early = surveys(ref)
          ? await reads.read(ref, () => before(ref, stop.signal))
          : undefined;
        if (stop.signal.aborted) return { ending: { kind: 'cancelled' } };
        if (early !== undefined) return early;
        running = runner.start(attempt);
        const end = await running.ended;
        return reads.read(ref, () => after(ref, end, stop.signal));
      })();
      return {
        ended,
        stop: () => {
          stop.abort();
          running?.stop();
        },
      };
    },
    progress: (ref) => runner.progress(ref) ?? reads.progress(ref),
  };
}
