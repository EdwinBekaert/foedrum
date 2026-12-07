// The close of a Brewery issue whose work merged (ADR 0296): a target repository's pull request
// names no Brewery issue, so no `Closes` line closes it on the merge; the engine does, through the
// ledger, once every pull request of the issue's batch merged. What is due comes from the recorded
// events alone (`pull_request.ended`); each effect is found by its key before it is applied
// (ADR 0033). A claimed batch's Brewery issue closes with its claim's release (ADR 0144). A split
// order's issue closes once every sub-order its latest breakdown keeps merged or was dropped
// (ADR 1570). A rack batch's issue closes once rack ran to its end, with no pull request
// (ADR 0387).

import { pullRequestOf } from '../schemas/events.ts';
import type { BatchEffectKey } from '../schemas/store.ts';
import { commentId, effectMarker, type IssueMarks, markedComment } from './claim-effects.ts';
import { breweryIssueOf, latestOf } from './claim-orders.ts';
import type { DriverEffects } from './driver.ts';
import { effectKey } from './effect-key.ts';
import type { EffectTarget } from './effects.ts';
import type { Batch, State } from './fold.ts';
import { orderEnd, subOrderRows } from './order-end.ts';
import { answerer } from './pull-request.ts';
import { plain } from './status-comment.ts';

export interface BreweryClosesOptions {
  marks: Pick<IssueMarks, 'findComment' | 'comment' | 'issueState' | 'setIssueState'>;
  /** The Brewery repository, `owner/name`. */
  brewery: string;
  /** The GitHub login gh uses, which a close names for who recorded a merge; none says "a person" (ADR 0509). */
  login: string | undefined;
}

/** The effects of a close, by the name its key carries: the comment first, then the close. */
const closeEffects = { comment: 'close.comment', issue: 'close.issue' } as const;

/** A close that is due: the Brewery issue, and the comment that names what merged. */
interface DueClose {
  issue: number;
  body: string;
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
const dueClose = (state: State, batch: Batch): DueClose | undefined => {
  if (batch.repo !== undefined) return undefined;
  const issue = breweryIssueOf(state, batch);
  if (issue === undefined || !latestOf(state, batch, issue)) return undefined;
  // A split order's batch opened no pull request: its sub-orders' are its work (ADR 0293).
  if (batch.decomposed === true) {
    const rows = subOrderRows(state, batch.issue);
    const end = orderEnd(rows);
    if (batch.lane.kind !== 'on_tap' || end?.kind !== 'done') return undefined;
    const dropped = rows
      .filter(({ state: where }) => where === 'dropped')
      .map(({ subOrder }) => `#${subOrder}`)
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
  // Rack ran to its end, with no pull request: its issue is closed, so the next opens (ADR 0387).
  const { lane } = batch;
  if (batch.recipe?.name === 'rack' && lane.kind === 'on_tap' && lane.pullRequests.length === 0) {
    return { issue, body: 'Rack ran; Foedrum closes this cleanup.' };
  }
  const merged = mergedWork(batch);
  if (merged.length === 0) return undefined;
  return { issue, body: `Merged as ${namesOf(merged).join(', ')}; Foedrum closes this issue.` };
};

/** The comment and the close of sub-order `issue`'s Brewery issue on `batch`, keyed by what the person recorded. */
const byHandClose = (
  batch: Batch,
  recorded: 'merged' | 'dropped',
  issue: number,
  body: string,
): { keys: BatchEffectKey[]; close: DueClose } => ({
  keys: ['comment', 'issue'].map((part) => ({
    batchId: batch.id,
    effect: `${recorded}.${issue}.${part}`,
  })),
  close: { issue, body },
});

/**
 * The closes due on `batch` for the sub-orders a person recorded merged while it was their order's
 * latest batch (ADR 1496): each one's Brewery issue, with a comment that names the pull request and
 * who recorded it: the login gh uses, never the terminal's user name the event keeps (ADR 0509). On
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
    return [byHandClose(batch, 'merged', issue, body)];
  });

/**
 * The closes due on `batch` for the sub-orders a person dropped while it was their order's latest
 * batch (ADR 1570): each one's Brewery issue, with a comment that says why and who recorded it, as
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
    return [byHandClose(batch, 'dropped', issue, body)];
  });

/**
 * Whether the close of `batch`'s Brewery issue, or of a sub-order merged or dropped by hand it
 * carries, is due and not all applied (ADR 0336): rack keeps the batch until
 * it is.
 */
export const closeStillDue = (state: State, batch: Batch): boolean => {
  const applied = (effect: string) =>
    state.effects.has(effectKey.encode({ batchId: batch.id, effect }));
  const own = dueClose(state, batch) !== undefined && !Object.values(closeEffects).every(applied);
  // Who the comment names does not change which keys are due.
  const byHand = [
    ...mergedByHandCloses(state, batch, undefined),
    ...droppedCloses(state, batch, undefined),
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
  const comment: EffectTarget = {
    find: async (key, signal) => {
      const { issue } = dueFor(key);
      const state = await marks.issueState(brewery, issue, signal);
      if (state === 'gone') return { result: 'gone' };
      const id = await marks.findComment(brewery, issue, effectMarker(key), signal);
      if (id !== undefined) return { result: commentId(id) };
      // Closed already, as a Closes line closed it before ADR 0296: nothing is said again.
      return state === 'closed' ? { result: 'closed' } : undefined;
    },
    apply: async (key, signal) => {
      const { issue, body } = dueFor(key);
      return commentId(await marks.comment(brewery, issue, markedComment(body, key), signal));
    },
  };
  const close: EffectTarget = {
    find: async (key, signal) => {
      const state = await marks.issueState(brewery, dueFor(key).issue, signal);
      if (state === 'gone') return { result: 'gone' };
      return state === 'closed' ? { result: null } : undefined;
    },
    apply: async (key, signal) => {
      await marks.setIssueState(brewery, dueFor(key).issue, 'closed', signal);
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
      const found = dueClose(state, batch);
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
