// The pull requests of one order name each other and the merge order: a section of each sub-order
// pull request's body, written with the body and kept up to date as its siblings open and end, one
// revision at a time through the ledger (docs/design/recipes/open-pull-request.md).

import { forAPerson } from '../schemas/claude-folder.ts';
import { type Dependency, pullRequestOf, type Surface } from '../schemas/events.ts';
import { filedPlanOf } from '../schemas/pilot-panel.ts';
import { type BatchEffectKey, SiblingResult } from '../schemas/store.ts';
import type { DriverEffects } from './driver.ts';
import { effectKey, numberedEffects } from './effect-key.ts';
import type { EffectTarget } from './effects.ts';
import type { State } from './fold.ts';
import { withoutSecrets } from './out-doc-text.ts';
import {
  bodyOwner,
  digestOf,
  MAX_SIBLINGS,
  markedBody,
  openedPullRequest,
  textAboveMarker,
  unlinked,
} from './pull-request.ts';
import type { PullRequestHost } from './pull-request-actions.ts';

/** The effect that writes revision `n` of the sibling section into `batchId`'s body. */
export const siblingKey = (batchId: string, revision: number): BatchEffectKey => ({
  batchId,
  effect: `siblings.${revision}`,
});

/**
 * Who can read a target repository, as the code host last said: `internal` is every
 * member of its enterprise; `unknown` when its answer could not be read.
 */
export type Visibility = 'public' | 'internal' | 'private' | 'unknown';

/** The visibility of a target repository, `owner/name`. */
export type VisibilityOf = (repo: string) => Visibility;

/**
 * Where a sub-order's pull request is: not opened yet, open, or how it ended; `dropped`: a person
 * decided it is not built, so it has none.
 */
export type SubOrderPullRequestState = 'none' | 'open' | 'merged' | 'closed' | 'dropped';

/** A sub-order of an order, in merge order, with its latest batch's pull request. */
export interface SubOrderPullRequest {
  subOrder: number;
  repo: string;
  /** The pull request's URL, when one of its batches opened one, or a person recorded it. */
  pullRequest?: string;
  state: SubOrderPullRequestState;
  /** Who recorded that its work merged in `pullRequest`, and from where, when a person did. */
  byHand?: { by: string; via: Surface };
  /** Why, who and from where, when a person dropped it. */
  dropped?: { reason: string; by: string; via: Surface };
}

/**
 * The sub-orders of order `order` its latest breakdown keeps, in the order their pull requests
 * merge: after every sub-order each waits for, else in the plan's order.
 */
export const subOrderPullRequests = (state: State, order: number): SubOrderPullRequest[] => {
  const split = state.orders.get(order);
  if (split === undefined) return [];
  // The latest breakdown lists no sub-order it cancelled (`order.decomposed`). A person's entry
  // never gets a batch or a pull request, so it is no part of the order's merge or end.
  const listed = split.subOrders.flatMap((issue) => {
    const subOrder = state.subOrders.get(issue);
    return subOrder === undefined || forAPerson(subOrder.touches) ? [] : [subOrder];
  });
  const kept = new Set(listed.map(({ issue }) => issue));
  const placed = new Set<number>();
  const sorted: typeof listed = [];
  while (sorted.length < listed.length) {
    const left = listed.filter(({ issue }) => !placed.has(issue));
    // A cycle, which a plan cannot hold, would place the rest in the plan's order.
    const next =
      left.find(({ issue }) =>
        split.dependencies.every(
          ({ subOrder, blockedBy }) =>
            subOrder !== issue || !kept.has(blockedBy) || placed.has(blockedBy),
        ),
      ) ?? left[0];
    if (next === undefined) break;
    placed.add(next.issue);
    sorted.push(next);
  }
  return sorted.map(({ issue, repo, batchIds, merged, dropped }) => {
    // A person's record of its merge stands for its batches' pull requests.
    if (merged !== undefined) {
      const { pullRequest, by, via } = merged;
      return { subOrder: issue, repo, pullRequest, state: 'merged', byHand: { by, via } };
    }
    if (dropped !== undefined) {
      const { reason, by, via } = dropped;
      return { subOrder: issue, repo, state: 'dropped', dropped: { reason, by, via } };
    }
    // The latest of its batches that opened a pull request.
    for (const batchId of [...batchIds].reverse()) {
      const url = openedPullRequest(state, batchId);
      if (url === undefined) continue;
      const end = state.batches.get(batchId)?.pullRequestEnds?.[url];
      return { subOrder: issue, repo, pullRequest: url, state: end ?? 'open' };
    }
    return { subOrder: issue, repo, state: 'none' };
  });
};

/** How wide a repository's readers are, `unknown` counted as `as`. */
const audience = (visibility: Visibility, as: 'public' | 'private'): number =>
  ({ private: 0, internal: 1, public: 2 })[visibility === 'unknown' ? as : visibility];

/**
 * Whether a pull request in `at` may name `repo`: everyone who reads it can read `repo` too, a
 * repository that could not be read counting as private, `at` as public.
 */
export const mayName = (visibility: VisibilityOf, at: string, repo: string): boolean =>
  audience(visibility(repo), 'private') >= audience(visibility(at), 'public');

/** Whether a text posted in `at` may hold `text`, by which of the repositories `named` it names. */
export const mayHold = (
  visibility: VisibilityOf,
  at: string,
  named: readonly string[],
  text: string,
): boolean => {
  const held = text.toLowerCase();
  return named.every(
    (repo) =>
      repo.toLowerCase() === at.toLowerCase() ||
      !held.includes(repo.toLowerCase()) ||
      mayName(visibility, at, repo),
  );
};

const HEADING = '## Pull requests of this order';
/** The line that ends the section, so a revision finds where it stops. */
const END = '<!-- foedrum:siblings -->';
/** The most sub-orders a line names as waiting for one, or as one waits for. */
const MOST_NAMED = 5;

/** `items` joined, the ones past `MOST_NAMED` counted. */
const named = (items: readonly string[], joiner: string): string => {
  const shown = items.slice(0, MOST_NAMED);
  const more = items.length - shown.length;
  return [...shown, ...(more > 0 ? [`${more} more`] : [])].join(joiner);
};

/** Who recorded a sub-order's merge by hand and from where, as `ada via terminal`. */
export const byHandText = ({ by, via }: { by: string; via: Surface }): string => `${by} via ${via}`;

/** How a sub-order's pull request stands, in words. */
export const stateText: Record<SubOrderPullRequestState, string> = {
  none: 'not opened yet',
  open: 'open',
  merged: 'merged',
  closed: 'closed without merging',
  dropped: 'not built',
};

/**
 * How a wait of `kind` reads: on the line of the one that waits for `ref`, a sub-order of repository
 * `by`, and on the line of the one `ref` waits for.
 */
const waitTexts = (
  kind: Dependency['kind'],
  ref: string,
  by: string,
): { blocker: string; waiter: string } => {
  switch (kind) {
    case 'code':
      return { blocker: `${ref} merges`, waiter: `${ref} waits for its merge` };
    // Only a person's entry waits for a branch, and no line here is one's.
    case 'branch':
    case 'release':
      return {
        blocker: `${ref} merges and ${by} has a release after it`,
        waiter: `${ref} waits for its release`,
      };
    default:
      throw new Error(`no words for a wait of kind ${kind satisfies never}`);
  }
};

/**
 * The title of the approved plan entry sub-order `issue` was opened from, as a pull request body
 * may show it; undefined when it has none, or its plan is not recorded as succeeded.
 */
const titleOf = (state: State, issue: number): string | undefined => {
  const origin = state.subOrders.get(issue)?.plan;
  if (origin === undefined) return undefined;
  const { batchId, stepId, attempt, entry } = origin;
  const ended = state.batches.get(batchId)?.steps.get(stepId)?.attempts.get(attempt);
  if (ended?.phase !== 'finished' || ended.outcome.kind !== 'succeeded') return undefined;
  const found = filedPlanOf(ended.outcome.output)?.subOrders.find(({ id }) => id === entry);
  return found === undefined
    ? undefined
    : unlinked(withoutSecrets(found.title, stepId, () => false));
};

/**
 * The sibling section of `batchId`'s pull request body, or undefined when the batch brews no
 * sub-order of an order with two or more. It names a sibling that has a pull request by its link,
 * one with none yet by its issue in the Brewery's repository `brewery` and its plan's title, and,
 * where not everyone who reads this pull request can read the sibling's repository, by its place in
 * the merge order. Without `brewery` it names the sibling's repository.
 */
export const siblingSection = (
  state: State,
  batchId: string,
  visibility: VisibilityOf,
  brewery?: string,
): string | undefined => {
  const batch = state.batches.get(batchId);
  if (batch === undefined || batch.repo !== undefined) return undefined;
  const own = state.subOrders.get(batch.issue);
  if (own === undefined || own.cancelled) return undefined;
  const entries = subOrderPullRequests(state, own.order);
  if (entries.length < 2) return undefined;
  // An older batch's pull request is not the sub-order's once a newer batch opened one.
  const mine = openedPullRequest(state, batchId);
  const picked = entries.find(({ subOrder }) => subOrder === own.issue)?.pullRequest;
  if (mine !== undefined && mine !== picked) return undefined;
  const dependencies: readonly Dependency[] = state.orders.get(own.order)?.dependencies ?? [];
  // The batch names itself the same before and after its pull request opens, so the open's section
  // is the one the next pass computes.
  const hidden = new Set(
    entries
      .filter(
        ({ subOrder, repo }) => subOrder !== own.issue && !mayName(visibility, own.repo, repo),
      )
      .map(({ subOrder }) => subOrder),
  );
  const refs = new Map(
    entries.map(({ subOrder, repo, pullRequest }, place) => {
      if (subOrder === own.issue) return [subOrder, 'this pull request'];
      if (hidden.has(subOrder))
        return [subOrder, `pull request ${place + 1} (in a private repository)`];
      if (pullRequest === undefined) {
        if (brewery === undefined) return [subOrder, repo];
        const title = titleOf(state, subOrder);
        return [subOrder, `${brewery}#${subOrder}${title === undefined ? '' : `: ${title}`}`];
      }
      const { repo: at, number } = pullRequestOf(pullRequest);
      return [subOrder, `${at}#${number}`];
    }),
  );
  const lines = entries.map(({ subOrder, repo, state: where }, at) => {
    const blockers = dependencies.flatMap(({ subOrder: blocked, blockedBy, kind }) => {
      const ref = blocked === subOrder ? refs.get(blockedBy) : undefined;
      if (ref === undefined) return [];
      const by = hidden.has(blockedBy)
        ? 'its repository'
        : (state.subOrders.get(blockedBy)?.repo ?? '');
      return [waitTexts(kind, ref, by).blocker];
    });
    const waiters = dependencies.flatMap(({ subOrder: waiting, blockedBy, kind }) => {
      const ref = blockedBy === subOrder ? refs.get(waiting) : undefined;
      return ref === undefined ? [] : [waitTexts(kind, ref, '').waiter];
    });
    const when =
      blockers.length > 0
        ? `merge after ${named(blockers, ' and ')}`
        : waiters.length > 0
          ? `merge first (${named(waiters, ', ')})`
          : 'merge in any order';
    if (subOrder === own.issue) return `${at + 1}. This pull request, in ${repo}: ${when}.`;
    const name = hidden.has(subOrder)
      ? 'A pull request in a private repository'
      : (refs.get(subOrder) ?? repo);
    return `${at + 1}. ${name}: ${stateText[where]}, ${when}.`;
  });
  const intro = `This pull request is one of ${entries.length} of one order. Merge them in this order:`;
  // Whole lines, within the room every body keeps for the section.
  const kept: string[] = [];
  let length = HEADING.length + intro.length + END.length + 200;
  for (const line of lines) {
    if (length + line.length + 1 > MAX_SIBLINGS) break;
    kept.push(line);
    length += line.length + 1;
  }
  const more = lines.length - kept.length;
  return [
    HEADING,
    intro,
    ...kept,
    ...(more > 0 ? [`And ${more} more pull requests of this order.`] : []),
    END,
  ].join('\n');
};

/** The sibling section `text` starts with, or undefined: it is always first (`pullRequestText`). */
const sectionOf = (text: string): string | undefined => {
  if (!text.startsWith(`${HEADING}\n`)) return undefined;
  const end = text.indexOf(`\n${END}`);
  return end < 0 ? undefined : text.slice(0, end + 1 + END.length);
};

/** `text` with `section` in place of the one it starts with, or before it when it has none. */
const withSection = (text: string, section: string): string => {
  const old = sectionOf(text);
  const rest = old === undefined ? text : text.slice(old.length).replace(/^\n+/, '');
  return rest === '' ? section : `${section}\n\n${rest}`;
};

export interface SiblingEffectsOptions {
  host: Pick<PullRequestHost, 'body' | 'update'>;
  /** Which target repositories the section may name in a public pull request. */
  visibility: VisibilityOf;
  /** The Brewery's repository, `owner/name`, as `siblingSection` takes it. */
  brewery?: string;
}

/** A revision that is due: the pull request it goes on, and the section it writes. */
interface DueSection {
  url: string;
  section: string;
  digest: string;
  /** How many sub-orders of the order have a pull request, which the section names. */
  opened: number;
}

/**
 * The revisions of each sub-order pull request's sibling section, for the driver: one whenever the
 * section changed since the latest recorded, as its siblings open and end, while it is open, and
 * once it merged only when a sibling opened since. A body someone edited is left as it is, as a
 * later round leaves it.
 */
export const siblingEffects = (options: SiblingEffectsOptions): DriverEffects => {
  const { host, visibility, brewery } = options;
  const due = new Map<string, DueSection>();
  const dueFor = (key: string): DueSection => {
    const found = due.get(key);
    if (found === undefined) throw new Error(`No sibling section ${key} is due`);
    return found;
  };
  const target: EffectTarget = {
    // Written by a run before that was killed before it recorded it, or by the open or a round.
    find: async (key, signal) => {
      const { url, section, digest, opened } = dueFor(key);
      const { batchId } = effectKey.decode(key);
      const body = await host.body(url, signal);
      if (bodyOwner(batchId, body).kind !== 'own') return undefined;
      return sectionOf(textAboveMarker(body)) === section
        ? { result: { section: digest, opened } satisfies SiblingResult }
        : undefined;
    },
    apply: async (key, signal): Promise<SiblingResult> => {
      const { url, section, digest, opened } = dueFor(key);
      const decoded = effectKey.decode(key);
      const body = await host.body(url, signal);
      const owner = bodyOwner(decoded.batchId, body);
      if (owner.kind === 'left') return { section: digest, opened, left: owner.left };
      await host.update(
        url,
        markedBody(decoded, withSection(textAboveMarker(body), section)),
        signal,
      );
      return { section: digest, opened };
    },
  };
  return {
    due: (state, batchId) => {
      const batch = state.batches.get(batchId);
      const url = openedPullRequest(state, batchId);
      const end = url === undefined ? undefined : batch?.pullRequestEnds?.[url];
      // A pull request closed without merging is no part of the order's merge any more.
      if (batch === undefined || url === undefined || end === 'closed') return [];
      const section = siblingSection(state, batchId, visibility, brewery);
      const order = state.subOrders.get(batch.issue)?.order;
      if (section === undefined || order === undefined) return [];
      const recorded = numberedEffects(
        state,
        (n) => siblingKey(batchId, n),
        SiblingResult,
        "a sibling section's revision",
      );
      const latest = recorded.at(-1);
      const digest = digestOf(section);
      if (latest?.section === digest) return [];
      const opened = subOrderPullRequests(state, order).filter(
        ({ pullRequest }) => pullRequest !== undefined,
      ).length;
      // A merged body is written again only to name a sibling that opened since: a blocker merges
      // before what waits for it opens, and is its merge commit's description already. One with no
      // recorded revision is left as it merged.
      if (end === 'merged' && (latest === undefined || latest.opened >= opened)) return [];
      const key = siblingKey(batchId, recorded.length + 1);
      due.set(effectKey.encode(key), { url, section, digest, opened });
      return [key];
    },
    target,
  };
};
