// The Brewery's own issues as an order's sub-orders: opened with their labels, linked under
// their order as sub-issues and to each other as "blocked by", the way GitHub records them
// (docs/design/intake/trackers.md). The target issues' `TargetTracker` stays read-only.

import { same } from './issue-claims.ts';

/**
 * A Brewery issue: its number, and the tracker's own handle for it, opaque to the engine, which a
 * link to it names it by (on GitHub, its REST id).
 */
export interface BreweryIssue {
  number: number;
  id: number;
}

/** An issue a link names: of the Brewery without `repo`, else of that repository. */
export interface LinkedIssue extends BreweryIssue {
  repo?: string;
}

/** Whether `found` is the issue `number` of `repo`, the Brewery's without one. */
export const sameIssue = (
  found: { repo?: string; number: number },
  repo: string | undefined,
  number: number,
): boolean =>
  found.number === number &&
  (repo === undefined
    ? found.repo === undefined
    : found.repo !== undefined && same(found.repo, repo));

/**
 * The Brewery's issues and their links, as its own identity sees and makes them. An add need not
 * be idempotent: a tracker may refuse a repeat, so a caller reads the list to tell a repeat from a
 * failure.
 * Every call stops when `signal` aborts.
 */
export interface SubIssues {
  /**
   * The issue of the Brewery its own identity opened whose body carries `marker`, or undefined.
   * `orderedAt` is when the batch the marker names was ordered, as for `IssueMarks.findIssue`.
   */
  findIssue(
    marker: string,
    signal?: AbortSignal,
    orderedAt?: string,
  ): Promise<BreweryIssue | undefined>;
  /** Opens an issue in the Brewery with `labels`. */
  openIssue(
    title: string,
    body: string,
    labels: readonly string[],
    signal?: AbortSignal,
  ): Promise<BreweryIssue>;
  /** The sub-issues of `parent`, in their order. */
  subIssues(parent: number, signal?: AbortSignal): Promise<BreweryIssue[]>;
  /** Adds the issue whose id is `childId` as a sub-issue of `parent`. */
  addSubIssue(parent: number, childId: number, signal?: AbortSignal): Promise<void>;
  /** The issues `issue` is blocked by, of every repository. */
  blockedBy(issue: number, signal?: AbortSignal): Promise<LinkedIssue[]>;
  /** Records `issue` as blocked by the issue whose id is `blockerId`. */
  addBlockedBy(issue: number, blockerId: number, signal?: AbortSignal): Promise<void>;
  /**
   * The issue `number` of `repo`, the Brewery's without one, as a link to it needs it: its id and
   * whether it is open, or that a person deleted it. A tracker without it links the Brewery's
   * sub-orders only.
   */
  linkable?(
    repo: string | undefined,
    number: number,
    signal?: AbortSignal,
  ): Promise<{ id: number; open: boolean } | 'deleted'>;
}
