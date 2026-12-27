// The close of a Brewery issue whose work merged: a target repository's pull request names no
// Brewery issue, so no `Closes` line closes it on the merge; the engine does, through the ledger,
// once every pull request of the issue's batch merged. What is due comes from the recorded events
// alone (`pull_request.ended`); each effect is found by its key before it is applied. A claimed
// batch's Brewery issue closes with its claim's release instead (claim-effects.ts). A split
// order's issue closes once every sub-order its latest breakdown keeps merged or was dropped. The
// issues `foedrum group` took into a ticket close the same way, once the ticket's work merged.

import { pullRequestOf } from '../schemas/events.ts';
import type { BatchEffectKey } from '../schemas/store.ts';
import { learnedPullRequests } from './approved-plan.ts';
import { commentId, effectMarker, type IssueMarks, markedComment } from './claim-effects.ts';
import { breweryIssueOf } from './claim-order-of.ts';
import { latestBatch, latestOf } from './claim-orders.ts';
import type { DriverEffects } from './driver.ts';
import { effectKey } from './effect-key.ts';
import type { EffectTarget } from './effects.ts';
import { type Batch, orderKey, type State } from './fold.ts';
import { groupedLabel, same } from './issue-claims.ts';
import { openedTickets } from './issue-ledger.ts';
import { batchRows, subOrderRows } from './order-end.ts';
import { droppedOf, orderEnd } from './order-end-rows.ts';
import { answerer } from './pull-request.ts';
import { cleansUp, learns, type Recipes } from './recipes.ts';
import { type Repositories, recipesFor } from './shelf.ts';
import { plain } from './status-comment.ts';

export interface BreweryClosesOptions {
  /** Without `labels`, no original of a ticket is closed: nothing says the ticket still holds it. */
  marks: Pick<IssueMarks, 'findComment' | 'comment' | 'issueState' | 'setIssueState'> &
    Partial<Pick<IssueMarks, 'labels'>>;
  /** The Brewery repository, `owner/name`. */
  brewery: string;
  /** The GitHub login gh uses, which a close names for who recorded a merge; none says "a person". */
  login: string | undefined;
  /** The Brewery's recipes, which say which batch cleaned up or learned (`cleansUp`, `learns`). */
  recipes?: Recipes;
  repositories?: Repositories | undefined;
}

/** The effects of a close, by the name its key carries: the comment first, then the close. */
const closeEffects = { comment: 'close.comment', issue: 'close.issue' } as const;

/** A close that is due: the issue, and the comment that names what merged. */
interface DueClose {
  /** `owner/name`, where it is not the Brewery's issue. */
  repo?: string | undefined;
  issue: number;
  body: string;
  /** An original of a ticket, which a person frees by taking its label off. */
  original?: boolean;
}

/** `pullRequests` as `owner/name#<n>`. */
const namesOf = (pullRequests: readonly string[]): string[] =>
  pullRequests.map((url) => {
    const { repo, number } = pullRequestOf(url);
    return `${repo}#${number}`;
  });

/** The pull requests of `batch` when every one of them merged; none while one is open or closed. */
const mergedWork = (batch: Batch): readonly string[] => {
  const { lane } = batch;
  if (lane.kind !== 'on_tap') return [];
  const ends = batch.pullRequestEnds ?? {};
  return lane.pullRequests.every((url) => ends[url] === 'merged') ? lane.pullRequests : [];
};

/**
 * The close due for `batch`: a Brewery issue's own batch whose pull requests all merged, while it
 * is the issue's latest batch, so an older one never closes an issue ordered again since.
 */
const dueClose = (state: State, batch: Batch, recipes?: Recipes): DueClose | undefined => {
  if (batch.repo !== undefined) return undefined;
  const issue = breweryIssueOf(state, batch);
  if (issue === undefined || !latestOf(state, batch, issue)) return undefined;
  // A split order's batch opened no pull request: its sub-orders' are its work.
  if (batch.decomposed === true) {
    const rows = subOrderRows(state, batch.issue);
    const end = orderEnd(rows);
    if (batch.lane.kind !== 'on_tap' || end?.kind !== 'done') return undefined;
    const dropped = droppedOf(rows)
      .map((subOrder) => `#${subOrder}`)
      .join(', ');
    if (end.pullRequests.length === 0) {
      return {
        issue,
        body: `Every sub-order was dropped, not built: ${dropped}. Foedrum closes this order.`,
      };
    }
    const names = namesOf(end.pullRequests).join(', ');
    const merged = `Every sub-order merged: ${names}. Foedrum closes this order.`;
    return {
      issue,
      body: dropped === '' ? merged : `${merged}\n\nDropped, not built: ${dropped}.`,
    };
  }
  // A cleanup ran to its end, with no pull request: its issue is closed, so the next opens.
  const { lane } = batch;
  const name = batch.recipe?.name ?? '';
  const titled = name.charAt(0).toUpperCase() + name.slice(1);
  const recipe = recipes?.find(name);
  if (
    recipe !== undefined &&
    cleansUp(recipe) &&
    lane.kind === 'on_tap' &&
    lane.pullRequests.length === 0
  ) {
    return { issue, body: `${titled} ran; Foedrum closes this cleanup.` };
  }
  // A learning batch that ended with no pull request, its write step skipped or with nothing to
  // write, leaves a person nothing to merge: its issue is closed, so its schedule opens the next.
  if (
    recipe !== undefined &&
    learns(recipe) &&
    lane.kind === 'on_tap' &&
    lane.pullRequests.length === 0 &&
    learnedPullRequests(batch).length === 0
  ) {
    return { issue, body: `${titled} ended; Foedrum closes this learning issue.` };
  }
  const merged = mergedWork(batch);
  if (merged.length === 0) return undefined;
  return { issue, body: `Merged as ${namesOf(merged).join(', ')}; Foedrum closes this issue.` };
};

/**
 * The comment and the close of `issue` on `batch`, keyed by why they are due: a sub-order a person
 * recorded merged or dropped, or an original of the ticket `batch` brews, in `repo`.
 */
const closeOf = (
  batch: Batch,
  why: 'merged' | 'dropped' | 'original',
  issue: number,
  body: string,
  repo?: string,
): { keys: BatchEffectKey[]; close: DueClose } => ({
  keys: ['comment', 'issue'].map((part) => ({
    batchId: batch.id,
    effect: `${why}.${issue}.${part}`,
  })),
  close: { repo, issue, body, original: why === 'original' },
});

/**
 * The closes due on `batch` for the sub-orders a person recorded merged while it was their order's
 * latest batch: each one's Brewery issue, with a comment that names the pull request and who
 * recorded it: the login gh uses, never the terminal's user name the event keeps. On
 * that batch only, so a later breakdown never writes them again.
 */
const mergedByHandCloses = (
  state: State,
  batch: Batch,
  login: string | undefined,
): { keys: BatchEffectKey[]; close: DueClose }[] =>
  [...state.subOrders.values()].flatMap(({ issue, merged }) => {
    if (merged === undefined || merged.closeOn !== batch.id) return [];
    const [name] = namesOf([merged.pullRequest]);
    const who = `${answerer(login)} via ${merged.via}`;
    const body = `Merged as ${name}, recorded by ${who}; Foedrum closes this issue.`;
    return [closeOf(batch, 'merged', issue, body)];
  });

/**
 * The closes due on `batch` for the sub-orders a person dropped while it was their order's latest
 * batch: each one's Brewery issue, with a comment that says why and who recorded it, as
 * `mergedByHandCloses` does.
 */
const droppedCloses = (
  state: State,
  batch: Batch,
  login: string | undefined,
): { keys: BatchEffectKey[]; close: DueClose }[] =>
  [...state.subOrders.values()].flatMap(({ issue, dropped }) => {
    if (dropped === undefined || dropped.closeOn !== batch.id) return [];
    const who = `${answerer(login)} via ${dropped.via}`;
    const body = `Dropped, not built: ${plain(dropped.reason)}; recorded by ${who}; Foedrum closes this issue.`;
    return [closeOf(batch, 'dropped', issue, body)];
  });

/** The merged pull requests of `batch`'s work, or none while any of it is left. */
const ticketWork = (state: State, batch: Batch): readonly string[] => {
  if (batch.decomposed !== true) return mergedWork(batch);
  const end = orderEnd(batchRows(state, batch));
  return batch.lane.kind === 'on_tap' && end?.kind === 'done' ? end.pullRequests : [];
};

/**
 * The closes due on `batch` for the issues grouped into the ticket it brews: once its work merged,
 * while it is the ticket's latest batch. A claimed ticket's are in its own repository.
 */
const originalCloses = (
  state: State,
  batch: Batch,
): { keys: BatchEffectKey[]; close: DueClose }[] => {
  const { issue, repo } = batch;
  const originals = openedTickets(state).get(orderKey(batch)) ?? [];
  if (latestBatch(state.batches.values(), issue, repo)?.id !== batch.id) return [];
  const merged = ticketWork(state, batch);
  if (merged.length === 0) return [];
  const body = `Merged as ${namesOf(merged).join(', ')} with #${issue}, which took this issue over; Foedrum closes it.`;
  return originals.map((original) => closeOf(batch, 'original', original, body, repo));
};

/**
 * Whether the close of `batch`'s Brewery issue, of a sub-order merged or dropped by hand it
 * carries, or of an issue grouped into it, is due and not all applied: rack keeps the batch until
 * it is. Without `recipes` no batch counts as a cleanup or as learning.
 */
export const closeStillDue = (state: State, batch: Batch, recipes?: Recipes): boolean => {
  const applied = (effect: string) =>
    state.effects.has(effectKey.encode({ batchId: batch.id, effect }));
  const own =
    dueClose(state, batch, recipes) !== undefined && !Object.values(closeEffects).every(applied);
  // Who the comment names does not change which keys are due.
  const byHand = [
    ...mergedByHandCloses(state, batch, undefined),
    ...droppedCloses(state, batch, undefined),
    ...originalCloses(state, batch),
  ].flatMap(({ keys }) => keys);
  return own || !byHand.every(({ effect }) => applied(effect));
};

/**
 * The close of each Brewery issue whose batch's pull requests all merged, for the driver: a comment
 * naming them, then the close. A person who deleted the issue ends both as `gone`, never a failure.
 * One closed already gets no comment.
 */
export const breweryCloseEffects = (options: BreweryClosesOptions): DriverEffects => {
  const { marks, brewery, login } = options;
  // The close behind each key `due` gave; the driver asks `due` before it applies a key.
  const due = new Map<string, DueClose>();
  const dueFor = (key: string): DueClose => {
    const found = due.get(key);
    if (found === undefined) throw new Error(`No Brewery issue close ${key} is due`);
    return found;
  };
  // Read at each effect, not when it fell due: a person may free an original at any time.
  const freed = async (key: string, signal?: AbortSignal): Promise<boolean> => {
    const { repo = brewery, issue, original } = dueFor(key);
    if (original !== true) return false;
    const on = (await marks.labels?.(repo, issue, signal)) ?? [];
    return !on.some((label) => same(label, groupedLabel));
  };
  const comment: EffectTarget = {
    find: async (key, signal) => {
      const { repo = brewery, issue } = dueFor(key);
      const state = await marks.issueState(repo, issue, signal);
      if (state === 'gone') return { result: 'gone' };
      const id = await marks.findComment(repo, issue, effectMarker(key), signal);
      if (id !== undefined) return { result: commentId(id) };
      // Closed already, whoever closed it: nothing is said again.
      if (state === 'closed') return { result: 'closed' };
      return (await freed(key, signal)) ? { result: 'freed' } : undefined;
    },
    apply: async (key, signal) => {
      const { repo = brewery, issue, body } = dueFor(key);
      return commentId(await marks.comment(repo, issue, markedComment(body, key), signal));
    },
  };
  const close: EffectTarget = {
    find: async (key, signal) => {
      const { repo = brewery, issue } = dueFor(key);
      const state = await marks.issueState(repo, issue, signal);
      if (state === 'gone') return { result: 'gone' };
      if (state === 'closed') return { result: null };
      return (await freed(key, signal)) ? { result: 'freed' } : undefined;
    },
    apply: async (key, signal) => {
      const { repo = brewery, issue } = dueFor(key);
      await marks.setIssueState(repo, issue, 'closed', signal);
      return null;
    },
  };
  // Every close's comment, its own issue's or a sub-order's merged or dropped by hand, ends in `.comment`.
  const targetOf = (key: string): EffectTarget =>
    effectKey.decode(key).effect.endsWith('.comment') ? comment : close;
  return {
    due: (state, batchId) => {
      const batch = state.batches.get(batchId);
      if (batch === undefined) return [];
      const { recipes, repositories } = options;
      const bound = recipes && recipesFor(recipes, state, batchId, repositories);
      const found = dueClose(state, batch, bound);
      const closes = [
        ...(found === undefined
          ? []
          : [
              {
                keys: [
                  { batchId, effect: closeEffects.comment },
                  { batchId, effect: closeEffects.issue },
                ],
                close: found,
              },
            ]),
        ...mergedByHandCloses(state, batch, login),
        ...droppedCloses(state, batch, login),
        ...originalCloses(state, batch),
      ];
      for (const { keys, close } of closes) {
        for (const key of keys) due.set(effectKey.encode(key), close);
      }
      return closes.flatMap(({ keys }) => keys);
    },
    target: {
      find: (key, signal) => targetOf(key).find(key, signal),
      apply: (key, signal) => targetOf(key).apply(key, signal),
    },
  };
};
