// A pull request that waits until another one is merged: which waits stand, whether one more would
// close a circle, the words every surface says of them, the read of how each awaited pull request
// stands, and the comment that says so on the waiting one (docs/design/humans/github.md).

import type { RepositoryVisibilities } from '../github/repository-visibility.ts';
import { pullRequestOf } from '../schemas/events.ts';
import type { BatchEffectKey } from '../schemas/store.ts';
import { commentId, markedComment } from './claim-effects.ts';
import type { CommandLog } from './command-log.ts';
import type { DriverEffects } from './driver.ts';
import { effectKey } from './effect-key.ts';
import type { EffectTarget } from './effects.ts';
import type { Batch, MergeAfter, State } from './fold.ts';
import type { TargetTracker } from './intake.ts';
import { type PullRequestState, same } from './issue-claims.ts';
import type { MergeBriefHost } from './merge-brief-post.ts';
import { mayName, type VisibilityOf } from './sibling-pull-requests.ts';

/** The waits that still hold the pull request `url` of `batch` back. */
export const standingWaits = (batch: Batch, url: string): MergeAfter[] =>
  (batch.mergeAfter ?? []).filter((wait) => !wait.ended && same(wait.pullRequest, url));

/**
 * How often something began to hold `url` of `batch` back: each wait set on it, and each close of
 * what one waits for. It only grows, so a message keyed by it is sent again after each.
 */
export const holdsOf = (batch: Batch, url: string): number =>
  (batch.mergeAfter ?? [])
    .filter((wait) => same(wait.pullRequest, url))
    .reduce((holds, { closes = 0 }) => holds + 1 + closes, 0);

/** Whether `wait` has not ended and its pull request, by the `ends` of its batch, has not either. */
const inForce = (ends: Batch['pullRequestEnds'], { ended, pullRequest }: MergeAfter): boolean =>
  !ended && ends?.[pullRequest] === undefined;

/** The pull requests from `from` to `to`, both included, each waiting for the next. */
export const waitPath = (state: State, from: string, to: string): string[] | undefined => {
  const edges = [...state.batches.values()].flatMap((batch) =>
    (batch.mergeAfter ?? []).filter((wait) => inForce(batch.pullRequestEnds, wait)),
  );
  const seen = new Set<string>();
  const walk = (at: string): string[] | undefined => {
    if (same(at, to)) return [at];
    if (seen.has(at.toLowerCase())) return undefined;
    seen.add(at.toLowerCase());
    for (const { pullRequest, other } of edges) {
      const rest = same(pullRequest, at) ? walk(other) : undefined;
      if (rest !== undefined) return [at, ...rest];
    }
    return undefined;
  };
  return walk(from);
};

/**
 * Why the wait of `pullRequest`, of `batch`, for `other` may not be set, or with `clear` not be
 * taken back.
 */
export const waitRefusal = (
  state: State,
  batch: Batch,
  { pullRequest, other }: { pullRequest: string; other: string },
  clear: boolean,
): string | undefined => {
  const waits = standingWaits(batch, pullRequest).some((wait) => same(wait.other, other));
  if (clear) return waits ? undefined : `${pullRequest} does not wait for ${other}`;
  if (waits) return `${pullRequest} waits for ${other} already`;
  const path = waitPath(state, other, pullRequest);
  if (path === undefined) return undefined;
  return path.length === 1
    ? `${pullRequest} cannot wait for itself`
    : `that wait would close a circle: ${[pullRequest, ...path].join(' waits for ')}`;
};

/** What the waiting pull request's texts say, each awaited one as `ref` names it. */
const awaitedText = (waits: readonly MergeAfter[], ref: (other: string) => string): string =>
  waits
    .map(({ other, closed }) =>
      closed
        ? `waits for ${ref(other)}, which was closed without a merge: it waits for a decision`
        : `waits for ${ref(other)} to merge`,
    )
    .join('; ');

/** What each pull request of `batch` that waits says of it (`awaitedText`), by its URL. */
export const awaitingOf = (
  batch: Batch,
  ref: (other: string) => string,
): ReadonlyMap<string, string> =>
  new Map(
    (batch.mergeAfter ?? []).flatMap(({ pullRequest }) => {
      const waits = standingWaits(batch, pullRequest);
      return waits.length === 0 ? [] : [[pullRequest, awaitedText(waits, ref)] as const];
    }),
  );

/**
 * How a public text on a page of `at`, a repository, names the pull request `other`: not at all
 * where not everyone who reads `at` can read its repository too.
 */
export const namedIn =
  (visibility: VisibilityOf, at: string, shown: (url: string) => string = (url) => url) =>
  (other: string): string => {
    const { repo } = pullRequestOf(other);
    return same(repo, at) || mayName(visibility, at, repo)
      ? shown(other)
      : 'a pull request in a private repository';
  };

export interface AwaitedReads {
  log: CommandLog;
  tracker: Pick<TargetTracker, 'pullRequest'>;
  clock: () => Date;
  failed: (what: string, error: unknown) => void;
}

/** Records how each awaited pull request stands, where that differs from what the log has. */
export const recordAwaited = async (
  { log, tracker, clock, failed }: AwaitedReads,
  signal: AbortSignal,
): Promise<void> => {
  for (const batch of log.state().batches.values()) {
    if (batch.lane.kind === 'cancelled') continue;
    for (const wait of batch.mergeAfter ?? []) {
      if (!inForce(batch.pullRequestEnds, wait)) continue;
      const { pullRequest, other, closed } = wait;
      let state: PullRequestState;
      try {
        state = await tracker.pullRequest(other, signal);
      } catch (error) {
        failed(`reading ${other}`, error);
        continue;
      }
      if (signal.aborted) return;
      if (state === (closed ? 'closed' : 'open')) continue;
      const event = {
        type: 'pull_request.awaited_read' as const,
        batchId: batch.id,
        pullRequest,
        other,
        state,
      };
      const decision = log.issue({ kind: 'record', event }, clock());
      if (decision.kind === 'refused') {
        failed(`recording how ${other} stands`, new Error(decision.reason));
      }
    }
  }
};

export interface MergeAfterEffectsOptions {
  host: Pick<MergeBriefHost, 'find' | 'create'>;
  /** Who can read each repository, read as a comment is written. */
  visibility: RepositoryVisibilities;
}

interface DueWait {
  wait: MergeAfter;
  repo: string;
  number: number;
}

/**
 * The comment on each pull request that waits, for the driver: one for each wait that stands, and
 * one more once the awaited pull request was closed without a merge.
 */
export const mergeAfterEffects = ({
  host,
  visibility,
}: MergeAfterEffectsOptions): DriverEffects => {
  // The comment behind each key `due` gave; the driver asks `due` before it applies a key.
  const dues = new Map<string, DueWait>();
  const dueFor = (key: string): DueWait => {
    const due = dues.get(key);
    if (due === undefined) throw new Error(`No wait comment ${key} is due`);
    return due;
  };
  const target: EffectTarget = {
    find: async (key, signal) => {
      const { repo, number } = dueFor(key);
      const found = await host.find(repo, number, markedComment('', key, '\n'), signal);
      return found === undefined ? undefined : { result: { comment: commentId(found.id) } };
    },
    apply: async (key, signal) => {
      const { wait, repo, number } = dueFor(key);
      await visibility.read(signal);
      const waits = awaitedText([wait], namedIn(visibility.of, repo));
      const text = `This pull request ${waits}. It is not ready while it waits.`;
      const body = markedComment(text, key);
      return { comment: commentId(await host.create(repo, number, body, signal)) };
    },
  };
  return {
    due: (state, batchId) => {
      const batch = state.batches.get(batchId);
      return (batch?.mergeAfter ?? []).flatMap((wait, i): BatchEffectKey[] => {
        const key = { batchId, effect: `wait.${i + 1}${wait.closed ? '.closed' : ''}` };
        const encoded = effectKey.encode(key);
        if (!inForce(batch?.pullRequestEnds, wait) || state.effects.has(encoded)) return [];
        dues.set(encoded, { wait, ...pullRequestOf(wait.pullRequest) });
        return [key];
      });
    },
    target,
  };
};
