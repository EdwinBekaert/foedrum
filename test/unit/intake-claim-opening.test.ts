// A claim's Brewery issue opens with the target issue's recipe label, so until the ledger
// records it the intake cannot tell it from an order of the Brewery's own: it orders no Brewery
// issue while an Ordered claimed batch has none recorded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { claimOpening } from '../../src/engine/claim-orders.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold, type State } from '../../src/engine/fold.ts';
import { intakeQueue, type Listing } from '../../src/engine/intake.ts';
import type { Claimant, TargetIssue } from '../../src/engine/issue-claims.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { createdOf } from '../helpers/fake-github-api.ts';

const brewery = 'alice/brewery';
const alice: Claimant = { brewery, login: 'alice' };
const routeBy = '2026-10-23T10:00:00.000Z';
const orderIssueOf = (batchId: string) => effectKey.encode({ batchId, effect: 'order.issue' });
const orderedWeb7 = eventBuilders['batch.ordered']({
  batchId: 'web-7',
  order: { issue: 7, repo: 'acme/web' },
  routeBy,
});
const openedWeb7 = eventBuilders['effect.applied']({ key: orderIssueOf('web-7'), result: 200 });
const routedWeb7 = recipeChosenBy.label({
  batchId: 'web-7',
  recipe: 'nip',
  reason: 'label',
  source: 'label',
});
const scheduledWeb7 = eventBuilders['step.scheduled']({
  batchId: 'web-7',
  stepId: 'plan',
  attempt: 1,
  deadlineAt: routeBy,
});
const stateOf = (...events: Event[]): State => fold(events);

describe('claimOpening (ADR 1381)', () => {
  it('holds while an Ordered claimed batch has no Brewery issue recorded', () => {
    assert.equal(claimOpening(stateOf(orderedWeb7)), true);
  });

  it('holds no more once the Brewery issue is recorded', () => {
    assert.equal(claimOpening(stateOf(orderedWeb7, openedWeb7)), false);
  });

  it('does not hold for a batch of a Brewery issue', () => {
    const ordered = eventBuilders['batch.ordered']({
      batchId: '7-1',
      order: { issue: 7 },
      routeBy,
    });
    assert.equal(claimOpening(stateOf(ordered)), false);
  });

  it('holds for a claimed batch that left Ordered before its Brewery issue was recorded', () => {
    const brewing = stateOf(orderedWeb7, routedWeb7, scheduledWeb7);
    assert.equal(brewing.batches.get('web-7')?.lane.kind, 'brewing');
    assert.equal(claimOpening(brewing), true);
  });

  it('holds no more once that batch recorded its Brewery issue: regression test', () => {
    const brewing = stateOf(orderedWeb7, routedWeb7, scheduledWeb7, openedWeb7);
    assert.equal(claimOpening(brewing), false);
  });

  it('does not hold for a claimed batch that ended without a Brewery issue', () => {
    const state = stateOf(
      eventBuilders['batch.ordered']({
        batchId: 'web-8',
        order: { issue: 8, repo: 'acme/web' },
        routeBy,
      }),
      eventBuilders['batch.cancelled']({
        at: '2026-10-23T09:00:00.000Z',
        batchId: 'web-8',
        by: 'ann',
        via: 'terminal',
      }),
    );
    assert.equal(state.batches.get('web-8')?.lane.kind, 'cancelled');
    assert.equal(claimOpening(state), false);
  });

  it('holds for a later batch of another issue, though an earlier one has its Brewery issue', () => {
    const state = stateOf(
      orderedWeb7,
      openedWeb7,
      eventBuilders['batch.ordered']({
        batchId: 'web-9',
        order: { issue: 9, repo: 'acme/web' },
        routeBy,
      }),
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
    assert.deepStrictEqual(queued(stateOf(orderedWeb7)), []);
  });

  it('orders none while a claimed batch that left Ordered has no Brewery issue recorded', () => {
    const brewing = stateOf(orderedWeb7, routedWeb7, scheduledWeb7);
    assert.deepStrictEqual(queued(brewing), []);
  });

  it("orders a labelled Brewery issue of another author while the claim opens, which the claimant's cannot be", () => {
    const state = stateOf(orderedWeb7);
    assert.deepStrictEqual(queued(state, 'bob'), [30]);
    assert.deepStrictEqual(queued(state, 'ALICE'), []);
  });

  it('orders it once the claim recorded its Brewery issue, which is another: regression test', () => {
    const state = stateOf(orderedWeb7, openedWeb7);
    assert.deepStrictEqual(queued(state), [30]);
  });

  it('never orders the one the claim recorded, whatever its label', () => {
    const state = stateOf(
      orderedWeb7,
      eventBuilders['effect.applied']({ key: orderIssueOf('web-7'), result: 30 }),
    );
    assert.deepStrictEqual(queued(state), []);
  });
});

describe('the intake queue holds back only a Brewery issue the opening claim can have made', () => {
  const claimedAt = '2026-10-23T09:00:00.000Z';
  const before = '2026-10-23T08:59:00.000Z';
  const after = '2026-10-23T09:00:30.000Z';
  const targetTitle = 'Add a --json flag';
  const claimedWeb7 = eventBuilders['batch.ordered']({
    batchId: 'web-7',
    order: { issue: 7, repo: 'acme/web' },
    routeBy,
    at: claimedAt,
  });
  /** A recipe-labelled Brewery issue of alice's, as the listing gives it, with its title and creation time. */
  const written = (title: string, created: string): TargetIssue => ({
    number: 30,
    state: 'open',
    pullRequest: false,
    labels: ['recipe:nip'],
    milestone: undefined,
    assignees: [],
    author: 'alice',
    created,
    blockedBy: 0,
    title,
  });
  /** The listing of the claimed repository, with the claim's target issue in it under `targetTitle`. */
  const web: Listing = {
    repository: { repo: 'acme/web', alias: 'web', filter: { labels: ['foedrum'] } },
    issues: [
      {
        number: 7,
        state: 'open',
        pullRequest: false,
        labels: ['foedrum'],
        milestone: undefined,
        assignees: ['alice'],
        author: 'alice',
        created: createdOf(7),
        blockedBy: 0,
        title: targetTitle,
      },
    ],
  };
  const queued = (found: TargetIssue): number[] =>
    intakeQueue(
      stateOf(claimedWeb7),
      { brewery: [found], repositories: [web] },
      { authors: ['alice', 'bob'], claimant: alice },
    ).map(({ order }) => order.issue);

  it('orders an older Brewery issue of the claimant with another title', () => {
    assert.deepStrictEqual(queued(written('Plan the release', before)), [30]);
  });

  it('orders a Brewery issue of the claimant created after the claim with another title', () => {
    assert.deepStrictEqual(queued(written('Plan the release', after)), [30]);
  });

  it("orders a Brewery issue of the claimant titled as the target issue that was created before the claim, which the claim's cannot be", () => {
    assert.deepStrictEqual(queued(written(targetTitle, before)), [30]);
  });

  it('orders none for a Brewery issue of the claimant created after the claim and titled as its target issue: regression test', () => {
    assert.deepStrictEqual(queued(written(targetTitle, after)), []);
  });
});
