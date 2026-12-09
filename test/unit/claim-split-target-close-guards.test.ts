// What bounds the close of the target issue of a split claimed order (ADR 1717): a release recorded
// before the close existed owes none, the release comment names a pull request in a repository its
// readers cannot read by its place only (ADR 0300), and an order with a dropped sub-order says how a
// person frees the issue.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { claimEffects } from '../../src/engine/claim-effects.ts';
import { claimStandingOf } from '../../src/engine/claim-orders.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold, type State } from '../../src/engine/fold.ts';
import type { Claimant } from '../../src/engine/issue-claims.ts';
import { splitDropped, splitPullRequests } from '../../src/engine/order-end.ts';
import type { VisibilityOf } from '../../src/engine/sibling-pull-requests.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { subOrderDropped } from '../helpers/sub-order-dropped.ts';
import { subOrderMerged } from '../helpers/sub-order-merged.ts';

const repo = 'acme/web';
const alice: Claimant = { brewery: 'alice/brewery', login: 'alice' };
const routeBy = '2026-12-09T10:00:00.000Z';
const why = 'measured again first';
const api = 'https://github.com/acme/api/pull/5';
const internal = 'https://github.com/acme/internal/pull/6';

/** Batch web-7 brews acme/web#7, whose order is the Brewery issue 40, split into #41 in acme/api and #42 in acme/internal. */
const claimed: Event[] = [
  eventBuilders['batch.ordered']({ batchId: 'web-7', order: { issue: 7, repo }, routeBy }),
  eventBuilders['effect.applied']({
    key: effectKey.encode({ batchId: 'web-7', effect: 'order.issue' }),
    result: 40,
  }),
  eventBuilders['order.decomposed']({
    batchId: 'web-7',
    subOrders: [
      { issue: 41, repo: 'acme/api' },
      { issue: 42, repo: 'acme/internal' },
    ],
  }),
  eventBuilders['batch.on_tap']({ batchId: 'web-7' }),
];
const bothMerged: Event[] = [
  subOrderMerged(41, api, 'web-7'),
  subOrderMerged(42, internal, 'web-7'),
];
const applied = (...effects: string[]): Event[] =>
  effects.map((effect) =>
    eventBuilders['effect.applied']({ key: effectKey.encode({ batchId: 'web-7', effect }) }),
  );

const batchOf = (state: State) => state.batches.get('web-7') ?? assert.fail('no batch web-7');
const visibility: VisibilityOf = (name) => (name === 'acme/internal' ? 'private' : 'public');

/** The effects due for batch web-7 after `events`, and the release comment they make on #7. */
const release = async (events: Event[], visible?: VisibilityOf) => {
  const github = fakeGitHub();
  const effects = claimEffects({
    claimant: alice,
    marks: github.marks(alice.login),
    claims: github.host,
    intakeLabel: () => 'foedrum:brew',
    ...(visible === undefined ? {} : { visibility: visible }),
  });
  const keys = effects.due(fold([...claimed, ...events]), 'web-7');
  const comment = keys.find(({ effect }) => effect === 'release.comment');
  if (comment !== undefined) await effects.target.apply(effectKey.encode(comment));
  return {
    due: keys.map(({ effect }) => effect),
    body: github.issue(repo, 7).comments.at(-1)?.body ?? '',
  };
};

describe('a release of a split order that was recorded before the target issue was closed (ADR 1717)', () => {
  const before = applied('release.label', 'release.comment', 'release.order', 'release.ref');

  it('owes no close of the target issue, and stands released', async () => {
    const { due } = await release([...bothMerged, ...before]);
    assert.ok(!due.includes('release.target'), due.join(', '));
    const state = fold([...claimed, ...bothMerged, ...before]);
    assert.equal(claimStandingOf(state, batchOf(state), repo), 'released');
  });

  it('still owes it while its claim ref is not released', async () => {
    const { due } = await release([...bothMerged, ...before.slice(0, 3)]);
    assert.ok(due.includes('release.target'), due.join(', '));
    const state = fold([...claimed, ...bothMerged, ...before.slice(0, 3)]);
    assert.equal(claimStandingOf(state, batchOf(state), repo), 'releasing');
  });
});

describe('the release comment of a split order names the pull requests that merged (ADR 1717, ADR 0300)', () => {
  it('names a pull request in a repository the target issue readers cannot read by its place only', async () => {
    const { body } = await release(bothMerged, visibility);
    assert.ok(body.includes(api), body);
    assert.ok(!body.includes(internal), body);
    assert.ok(body.includes('a pull request in a private repository'), body);
  });

  it('names every pull request when no visibility is given, or each repository is public', async () => {
    for (const visible of [undefined, () => 'public' as const]) {
      const { body } = await release(bothMerged, visible);
      assert.ok(body.includes(api) && body.includes(internal), body);
      assert.ok(!body.includes('private repository'), body);
    }
  });

  it('names a pull request that sub-orders bottled together share once', async () => {
    const { body } = await release([
      subOrderMerged(41, api, 'web-7'),
      subOrderMerged(42, api, 'web-7'),
    ]);
    assert.equal(body.split(api).length, 2, body);
  });

  it('says how to free the issue when a sub-order was dropped', async () => {
    const { body } = await release([
      subOrderMerged(41, api, 'web-7'),
      subOrderDropped(42, why, 'web-7'),
    ]);
    assert.match(body, /stays open for a person to decide\. Unassign the issue/);
  });
});

describe('the sub-orders of a split order that a person dropped, and the pull requests of the others (ADR 1570)', () => {
  const state = (...events: Event[]) => {
    const folded = fold([...claimed, ...events]);
    return { folded, batch: batchOf(folded) };
  };

  it('are none, some or all of them', () => {
    const none = state(...bothMerged);
    assert.equal(splitDropped(none.folded, none.batch), undefined);
    const some = state(subOrderMerged(41, api, 'web-7'), subOrderDropped(42, why, 'web-7'));
    assert.equal(splitDropped(some.folded, some.batch), 'some');
    const all = state(subOrderDropped(41, why, 'web-7'), subOrderDropped(42, why, 'web-7'));
    assert.equal(splitDropped(all.folded, all.batch), 'all');
  });

  it('leave the pull requests of the others, each with its sub-order repository, merged once', () => {
    const some = state(subOrderDropped(41, why, 'web-7'), subOrderMerged(42, internal, 'web-7'));
    assert.deepStrictEqual(splitPullRequests(some.folded, some.batch), [
      { repo: 'acme/internal', pullRequest: internal },
    ]);
  });
});
