// What a person reads a batch as: one of five states, worked out here from its lane and attempts
// and shown alike by the status comment, the plan comment, `foedrum status` and `foedrum stuck`
// (docs/design/humans/states.md). The lanes stay the engine's; each surface writes its own few words after the
// state's.

import type { Surface } from '../schemas/events.ts';
import type { InfectionVerdict } from '../schemas/step-outcome.ts';
import { followedPullRequests } from './approved-plan.ts';
import { attemptsUnderWay, type Batch } from './fold.ts';
import type { SubOrderRow } from './order-end.ts';
import { droppedOf, orderEnd } from './order-end-rows.ts';
import { atGate, planApproval } from './plan-applied.ts';
import { scopeAt } from './scope-review.ts';

/** What a batch waits for a person to do. */
export type WaitingFor =
  | { kind: 'approve' }
  /** The approve of a pilot's scope. */
  | { kind: 'approve_scope' }
  /** A human gate's go. */
  | { kind: 'go' }
  | { kind: 'answer' }
  | { kind: 'session' }
  | { kind: 'stopped'; by: string }
  | { kind: 'failure' }
  | { kind: 'merge'; pullRequests: readonly string[] }
  | { kind: 'open_order'; subOrders: readonly number[] };

/** How a batch ended. */
export type DoneHow =
  | { kind: 'pull_requests'; merged: readonly string[]; closed: readonly string[] }
  | { kind: 'sub_orders'; dropped?: readonly number[] }
  | { kind: 'cancelled'; by: string; via: Surface }
  | { kind: 'closed'; verdict: InfectionVerdict; by: string; via: Surface }
  | { kind: 'no_pull_request' };

/** How a split order ended, in words: the sub-orders a person dropped are named. */
export const subOrdersDoneWords = (dropped: readonly number[] | undefined): string =>
  dropped === undefined
    ? 'every sub-order merged'
    : `every sub-order merged or dropped (${dropped.map((issue) => `#${issue}`).join(', ')})`;

export type BatchState =
  /** Brewing, with attempts scheduled and none started: nothing runs it yet. */
  | { kind: 'ready' }
  | { kind: 'running'; subOrders?: readonly number[] }
  | { kind: 'queued' }
  | { kind: 'waiting'; for: WaitingFor }
  | { kind: 'done'; how: DoneHow };

/** The state's own words, as `foedrum status` writes them; the comments capitalise the first. */
export const stateWords: Record<BatchState['kind'], string> = {
  ready: 'ready',
  running: 'running',
  queued: 'queued',
  waiting: 'waiting for you',
  done: 'done',
};

/**
 * What every surface says after a Ready batch's state: the attempts that wait, whether for a
 * brewing place, for serve or for their start.
 */
export const readyWords = (batch: Batch): string => {
  const waiting = [...batch.steps.values()].flatMap((step) =>
    attemptsUnderWay(step).map(({ attempt }) => `${step.id} #${attempt}`),
  );
  return `${waiting.join(', ')} ${waiting.length === 1 ? 'is' : 'are'} scheduled, not started yet`;
};

/** `batch`'s state, with `rows`, its order's sub-orders in merge order once it is split. */
export const batchState = (batch: Batch, rows: readonly SubOrderRow[] = []): BatchState => {
  const { lane } = batch;
  switch (lane.kind) {
    case 'ordered':
    case 'conditioning':
      return { kind: 'queued' };
    case 'brewing': {
      // Between steps, with no attempt under way, a batch still runs.
      const underWay = [...batch.steps.values()].flatMap(attemptsUnderWay);
      const unstarted = underWay.every(({ phase }) => phase === 'scheduled');
      return underWay.length > 0 && unstarted ? { kind: 'ready' } : { kind: 'running' };
    }
    case 'stuck':
      return { kind: 'waiting', for: stuckFor(batch, lane.reason) };
    case 'on_tap': {
      const ends = batch.pullRequestEnds ?? {};
      const followed = followedPullRequests(batch);
      const open = followed.filter((url) => ends[url] === undefined);
      if (open.length > 0) return { kind: 'waiting', for: { kind: 'merge', pullRequests: open } };
      if (followed.length > 0) {
        const merged = followed.filter((url) => ends[url] === 'merged');
        const closed = followed.filter((url) => ends[url] === 'closed');
        return { kind: 'done', how: { kind: 'pull_requests', merged, closed } };
      }
      // A bug report a person closed by the verdict of its check built nothing.
      if (batch.closed !== undefined) {
        const { verdict, by, via } = batch.closed;
        return { kind: 'done', how: { kind: 'closed', verdict, by, via } };
      }
      // A plan a person approved hands its work to its sub-orders; a human gate's go hands it to
      // nothing.
      if (planApproval(batch) === undefined && rows.length === 0) {
        return { kind: 'done', how: { kind: 'no_pull_request' } };
      }
      const end = orderEnd(rows);
      const dropped = droppedOf(rows);
      if (end?.kind === 'done') {
        const how: DoneHow =
          dropped.length === 0 ? { kind: 'sub_orders' } : { kind: 'sub_orders', dropped };
        return { kind: 'done', how };
      }
      if (end !== undefined && end.left.length > 0) {
        const subOrders = end.left.map(({ subOrder }) => subOrder);
        return { kind: 'waiting', for: { kind: 'open_order', subOrders } };
      }
      const brewing = rows.filter(({ state }) => state !== 'dropped');
      return { kind: 'running', subOrders: brewing.map(({ subOrder }) => subOrder) };
    }
    case 'cancelled':
      return { kind: 'done', how: { kind: 'cancelled', by: lane.by, via: lane.via } };
    // A lane this Foedrum cannot read: each surface shows the batch as one it cannot read.
    default: {
      const unhandled: never = lane;
      throw new Error(`Unhandled lane ${JSON.stringify(unhandled)}`);
    }
  }
};

const stuckFor = (
  batch: Batch,
  reason: Extract<Batch['lane'], { kind: 'stuck' }>['reason'],
): WaitingFor => {
  switch (reason.kind) {
    case 'plan_review':
      if (atGate(batch, reason)) return { kind: 'go' };
      return { kind: scopeAt(batch, reason) === undefined ? 'approve' : 'approve_scope' };
    case 'needs_input':
    case 'order_changed':
    case 'sanitize':
    case 'proof_changed':
    case 'push_refused':
    case 'guest_brief':
    case 'broken_project':
      return { kind: 'answer' };
    case 'waiting_for_session':
      return { kind: 'session' };
    case 'stopped':
      return { kind: 'stopped', by: reason.by };
    case 'blocked':
    case 'attempts_exhausted':
    case 'deadline_passed':
    case 'failing':
    case 'stalled':
    case 'routing':
    case 'pull_request_failed':
    case 'head_moved':
      return { kind: 'failure' };
    default: {
      const unhandled: never = reason;
      throw new Error(`Unhandled stuck reason ${JSON.stringify(unhandled)}`);
    }
  }
};

/**
 * What a batch waits for, in the few words every surface shows after "waiting for you"; `name`
 * writes a person's login as the surface shows it.
 */
export const waitingWords = (waiting: WaitingFor, name: (text: string) => string): string => {
  switch (waiting.kind) {
    case 'approve':
      return 'approve the plan';
    case 'approve_scope':
      return 'approve the scope';
    case 'go':
      return 'give your go';
    case 'answer':
      return 'answer a question';
    case 'session':
      return 'open its session';
    case 'stopped':
      return `stopped by ${name(waiting.by)} (retry or cancel)`;
    case 'failure':
      return 'look at a failure';
    case 'merge':
      return 'merge a pull request';
    case 'open_order':
      return 'see to what keeps the order open';
    default:
      return waiting satisfies never;
  }
};
