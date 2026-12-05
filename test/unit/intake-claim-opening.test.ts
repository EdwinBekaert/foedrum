// A claim's Brewery issue opens with the target issue's recipe label (ADR 1381), so until the ledger
// records it the intake cannot tell it from an order of the Brewery's own: it orders no Brewery
// issue while an Ordered claimed batch has none recorded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { claimOpening } from '../../src/engine/claim-orders.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold, type State } from '../../src/engine/fold.ts';
import { intakeQueue } from '../../src/engine/intake.ts';
import type { Claimant, TargetIssue } from '../../src/engine/issue-claims.ts';
import type { Event } from '../../src/schemas/events.ts';
import { createdOf } from '../helpers/fake-github-api.ts';

const brewery = 'alice/brewery';
const alice: Claimant = { brewery, login: 'alice' };
const routeBy = '2026-10-23T10:00:00.000Z';
const ordered = (batchId: string, issue: number, repo?: string): Event => ({
  type: 'batch.ordered',
  batchId,
  order: repo === undefined ? { issue } : { issue, repo },
  routeBy,
});
const opened = (batchId: string, result: number): Event => ({
  type: 'effect.applied',
  key: effectKey.encode({ batchId, effect: 'order.issue' }),
  result,
});
const routed = (batchId: string): Event => ({
  type: 'batch.recipe_chosen',
  batchId,
  recipe: 'nip',
  reason: 'label',
  source: 'label',
});
const scheduled = (batchId: string): Event => ({
  type: 'step.scheduled',
  batchId,
  stepId: 'plan',
  attempt: 1,
  deadlineAt: routeBy,
});
const cancelled = (batchId: string): Event => ({
  type: 'batch.cancelled',
  at: '2026-10-23T09:00:00.000Z',
  batchId,
  by: 'ann',
  via: 'terminal',
});
const stateOf = (...events: Event[]): State => fold(events);

describe('claimOpening (ADR 1381)', () => {
  it('holds while an Ordered claimed batch has no Brewery issue recorded', () => {
    assert.equal(claimOpening(stateOf(ordered('web-7', 7, 'acme/web'))), true);
  });

  it('holds no more once the Brewery issue is recorded', () => {
    assert.equal(
      claimOpening(stateOf(ordered('web-7', 7, 'acme/web'), opened('web-7', 200))),
      false,
    );
  });

  it('does not hold for a batch of a Brewery issue', () => {
    assert.equal(claimOpening(stateOf(ordered('7-1', 7))), false);
  });

  it('holds for a claimed batch that left Ordered before its Brewery issue was recorded', () => {
    const brewing = stateOf(ordered('web-7', 7, 'acme/web'), routed('web-7'), scheduled('web-7'));
    assert.equal(brewing.batches.get('web-7')?.lane.kind, 'brewing');
    assert.equal(claimOpening(brewing), true);
  });

  it('holds no more once that batch recorded its Brewery issue: regression test', () => {
    const brewing = stateOf(
      ordered('web-7', 7, 'acme/web'),
      routed('web-7'),
      scheduled('web-7'),
      opened('web-7', 200),
    );
    assert.equal(claimOpening(brewing), false);
  });

  it('does not hold for a claimed batch that ended without a Brewery issue', () => {
    const state = stateOf(ordered('web-8', 8, 'acme/web'), cancelled('web-8'));
    assert.equal(state.batches.get('web-8')?.lane.kind, 'cancelled');
    assert.equal(claimOpening(state), false);
  });

  it('holds for a later batch of another issue, though an earlier one has its Brewery issue', () => {
    const state = stateOf(
      ordered('web-7', 7, 'acme/web'),
      opened('web-7', 200),
      ordered('web-9', 9, 'acme/web'),
    );
    assert.equal(claimOpening(state), true);
  });
});

describe('the intake queue while a claim opens its Brewery issue (ADR 1381)', () => {
  const labelled = (number: number, author = 'alice'): TargetIssue => ({
    number,
    state: 'open',
    pullRequest: false,
    labels: ['recipe:nip'],
    milestone: undefined,
    assignees: [],
    author,
    created: createdOf(number),
    blockedBy: 0,
  });
  const queued = (state: State, author = 'alice') =>
    intakeQueue(
      state,
      { brewery: [labelled(30, author)], repositories: [] },
      { authors: ['alice', 'bob'], claimant: alice },
    ).map(({ order }) => order.issue);

  it('orders no labelled Brewery issue until the claim records its own', () => {
    assert.deepStrictEqual(queued(stateOf(ordered('web-7', 7, 'acme/web'))), []);
  });

  it('orders none while a claimed batch that left Ordered has no Brewery issue recorded', () => {
    const brewing = stateOf(ordered('web-7', 7, 'acme/web'), routed('web-7'), scheduled('web-7'));
    assert.deepStrictEqual(queued(brewing), []);
  });

  it("orders a labelled Brewery issue of another author while the claim opens, which the claimant's cannot be", () => {
    const state = stateOf(ordered('web-7', 7, 'acme/web'));
    assert.deepStrictEqual(queued(state, 'bob'), [30]);
    assert.deepStrictEqual(queued(state, 'ALICE'), []);
  });

  it('orders it once the claim recorded its Brewery issue, which is another: regression test', () => {
    const state = stateOf(ordered('web-7', 7, 'acme/web'), opened('web-7', 200));
    assert.deepStrictEqual(queued(state), [30]);
  });

  it('never orders the one the claim recorded, whatever its label', () => {
    const state = stateOf(ordered('web-7', 7, 'acme/web'), opened('web-7', 30));
    assert.deepStrictEqual(queued(state), []);
  });
});
