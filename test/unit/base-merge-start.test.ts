// Which rounds merge the base at their start: a route with a cause does, a failed
// check's round only when that check merges the base itself, never a round with no route; and the
// Gauger's round the tests guard's hand-over sent, when the round it was handed over from did. Pure.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mergeRouteOf, startsWithMerge } from '../../src/engine/base-merge.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event, ScheduleRoute } from '../../src/schemas/events.ts';
import {
  guardRefusedAttempt,
  retriedAttempt,
  scheduledAttempt,
  startedAttempt,
} from '../helpers/commit-round-events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

type Route = NonNullable<ReturnType<typeof mergeRouteOf>>;

const tip = 'e'.repeat(40);
const mergesGreen = (stepId: string): boolean => stepId === 'green';

describe('startsWithMerge: a failed check merges the base at the start of its round only when the check merges it itself (ADR 0502)', () => {
  it("merges for a failed check of a step that merges the base, green's", () => {
    assert.equal(startsWithMerge({ from: 'green', why: 'failed' }, mergesGreen), true);
  });

  it("does not merge for a failed check of a step that does not, a red proof's", () => {
    assert.equal(startsWithMerge({ from: 'red', why: 'failed' }, mergesGreen), false);
  });

  it('merges for a check of any step whose failure names a conflict', () => {
    const route: Route = { from: 'red', why: 'failed', cause: { kind: 'conflict', tip } };
    assert.equal(startsWithMerge(route, mergesGreen), true);
  });

  it("merges for a pull request's route, whatever step it comes from", () => {
    const route: Route = {
      from: 'open',
      why: 'pull_request',
      pullRequest: 'https://github.com/o/r/pull/1',
      head: tip,
      cause: 'conflict',
      tip,
    };
    assert.equal(startsWithMerge(route, mergesGreen), true);
  });

  it('does not merge for no route, whatever steps merge the base', () => {
    assert.equal(
      startsWithMerge(undefined, () => true),
      false,
    );
  });
});

describe("the Gauger's round the tests guard's hand-over sent merges the base when the round it was handed over from did (#1626)", () => {
  const deadlineAt = '2026-12-31T00:00:00.000Z';
  const ordered: Event[] = [
    eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 1 }, routeBy: deadlineAt }),
    recipeChosenBy.label({ batchId: 'b1', recipe: 'nip', reason: 'label' }),
  ];
  const handOver: ScheduleRoute = { from: 'implement', why: 'failed' };
  const pullRequest = 'https://github.com/o/r/pull/1';

  /** Attempt `attempt` of the Gauger, in batch b1 where the Cellarman's attempt the guard refused was sent by `sent`. */
  const merges = (sent: ScheduleRoute | undefined, attempt = 2, more: Event[] = []): boolean => {
    const events: Event[] = [
      ...ordered,
      scheduledAttempt('implement', 2, sent),
      startedAttempt('implement', 2, tip),
      guardRefusedAttempt('implement', 2),
      scheduledAttempt('gauge', 2, handOver),
      ...more,
    ];
    const batch = fold(events).batches.get('b1');
    assert.ok(batch);
    return startsWithMerge(
      mergeRouteOf(batch, { batchId: 'b1', stepId: 'gauge', attempt }),
      mergesGreen,
    );
  };

  it("merges when the refused round was sent back by green's failed check, whose failure only the merge causes", () => {
    assert.equal(merges({ from: 'green', why: 'failed' }), true);
  });

  it("merges when the refused round was sent back by a pull request's failed check on its merged tree", () => {
    const sent: ScheduleRoute = {
      from: 'open',
      why: 'pull_request',
      pullRequest,
      head: tip,
      cause: 'merged_check',
      tip,
    };
    assert.equal(merges(sent), true);
  });

  it('merges at a retry of that Gauger round too', () => {
    assert.equal(merges({ from: 'green', why: 'failed' }, 3, [retriedAttempt('gauge', 3)]), true);
  });

  it("does not merge when the refused round was sent back by a red proof's failed check: regression test", () => {
    assert.equal(merges({ from: 'red', why: 'failed' }), false);
  });

  it('does not merge when the refused round was a first attempt, which started at the task tree: regression test', () => {
    assert.equal(merges(undefined), false);
  });

  it("does not merge when the refused round was sent back by a Taster's findings: regression test", () => {
    assert.equal(merges({ from: 'taste', why: 'findings' }), false);
  });

  it("does not merge when the refused round was sent back by a pull request's failed head checks: regression test", () => {
    const sent: ScheduleRoute = { from: 'open', why: 'pull_request', pullRequest, head: tip };
    assert.equal(merges(sent), false);
  });

  it("does not merge for a Gauger's round a failed red proof sent back, which no refused round came before: regression test", () => {
    const events: Event[] = [
      ...ordered,
      scheduledAttempt('gauge', 2, { from: 'red', why: 'failed' }),
    ];
    const batch = fold(events).batches.get('b1');
    assert.ok(batch);
    const route = mergeRouteOf(batch, { batchId: 'b1', stepId: 'gauge', attempt: 2 });
    assert.equal(startsWithMerge(route, mergesGreen), false);
  });
});
