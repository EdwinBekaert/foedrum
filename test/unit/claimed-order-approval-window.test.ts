// The claim of a claimed order whose plan is approved is held from the approval on, before the
// driver records its breakdown (ADR 0545): `approve` records the batch on tap with no pull request,
// and the pass that opens the sub-issues is the one that would release the claim as 'ended without a
// pull request'. The events come from the commands, in the order the intake records them (ADR 0021).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { claimEffects } from '../../src/engine/claim-effects.ts';
import { claimStandingOf } from '../../src/engine/claim-orders.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { splitMerged } from '../../src/engine/order-end.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { PlanReport } from '../../src/schemas/plan.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';

const web = 'acme/web';
const at = '2026-10-15T12:00:00.000Z';
const recipes = fakeRecipes({ pale: fakeRecipe({ steps: ['plan'], pullRequests: [] }) });
const plan: PlanReport = {
  subOrders: [
    {
      id: 'api',
      title: 'Build api',
      repo: web,
      size: { lines: 300, mechanism: 'one endpoint' },
      doneWhen: 'api answers 200',
      touches: [{ path: 'src/api.ts' }],
      dependencies: [],
      recipe: 'tdd',
      why: 'a test can pin it',
      ready: true,
    },
  ],
};
const planned: Ending = {
  kind: 'succeeded',
  output: JSON.parse(
    JSON.stringify({ status: 'done', summary: 'A plan', assumptions: [], ...plan }),
  ),
};
const orderOpened: Event = {
  type: 'effect.applied',
  key: effectKey.encode({ batchId: 'web-3', effect: 'order.issue' }),
  result: 20,
};
const releases = ['release.label', 'release.comment', 'release.order', 'release.ref'];

describe("a claimed order's approved plan holds its claim before the breakdown (ADR 0545)", () => {
  /** The log of batch web-3 with its plan approved and its Brewery issue opened, nothing applied. */
  const approved = () => {
    const store = openSqliteEventStore(':memory:');
    const log = createCommandLog({ store, recipes });
    const issue = (command: Parameters<typeof log.issue>[0]): void => {
      const decision = log.issue(command, new Date(at));
      assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    };
    issue({ kind: 'order', batchId: 'web-3', order: { issue: 3, repo: web } });
    issue({ kind: 'route', batchId: 'web-3', recipe: 'pale', reason: 'label', source: 'label' });
    const ref = { batchId: 'web-3', stepId: 'plan', attempt: 1 };
    issue({ kind: 'record', event: { type: 'step.started', at, ...ref } });
    issue({ kind: 'finish', ...ref, ending: planned });
    issue({ kind: 'approve', batchId: 'web-3', by: 'grace', via: 'terminal' });
    issue({ kind: 'record', event: orderOpened });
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
      assert.equal(claimStandingOf(state, batch, web), 'held');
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
