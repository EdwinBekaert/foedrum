// The claim of a claimed order whose plan is approved is held from the approval on, before the
// driver records its breakdown: `approve` records the batch on tap with no pull request,
// and the pass that opens the sub-issues is the one that would release the claim as 'ended without a
// pull request'. The events come from the commands, in the order the intake records them.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { claimEffects } from '../../src/engine/claim-effects.ts';
import { claimStandingOf } from '../../src/engine/claim-orders.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { splitMerged } from '../../src/engine/order-end.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import {
  approveClaimedPlan,
  CLAIMED_REPO,
  claimedOrderOpened,
  claimedRecipes,
  issueAccepted,
} from '../helpers/claimed-order-approval.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';

const releases = [
  'release.label',
  'release.comment',
  'release.order',
  'release.target',
  'release.ref',
];

describe("a claimed order's approved plan holds its claim before the breakdown (ADR 0545)", () => {
  /** The log of batch web-3 with its plan approved and its Brewery issue opened, nothing applied. */
  const approved = () => {
    const store = openSqliteEventStore(':memory:');
    const log = createCommandLog({ store, recipes: claimedRecipes });
    approveClaimedPlan(log);
    issueAccepted(log, { kind: 'record', event: claimedOrderOpened });
    return { log, store };
  };

  it('is held, and a split with none merged, while no breakdown is recorded', () => {
    const { log, store } = approved();
    try {
      const state = log.state();
      const batch = state.batches.get('web-3') ?? assert.fail('no batch web-3');
      assert.equal(batch.lane.kind, 'on_tap');
      assert.equal(batch.decomposed, undefined);
      assert.equal(splitMerged(state, batch), false);
      assert.equal(claimStandingOf(state, batch, CLAIMED_REPO), 'held');
    } finally {
      store.close();
    }
  });

  it('is due its marks and none of its release', () => {
    const { log, store } = approved();
    try {
      const github = fakeGitHub();
      const effects = claimEffects({
        claimant: { brewery: 'alice/brewery', login: 'alice' },
        marks: github.marks('alice'),
        claims: github.host,
        intakeLabel: () => 'foedrum:brew',
      });
      const due = effects.due(log.state(), 'web-3').map(({ effect }) => effect);
      assert.ok(due.includes('claim.label'), due.join(', '));
      assert.deepStrictEqual(
        due.filter((effect) => releases.includes(effect)),
        [],
      );
    } finally {
      store.close();
    }
  });
});
