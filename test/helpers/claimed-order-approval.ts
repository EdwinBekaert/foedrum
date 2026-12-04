// The commands that approve the plan of a claimed order: batch web-3 brews acme/web#3, whose plan has
// one sub-order, and whose Brewery issue is 20 once the ledger records it (ADR 0144, ADR 0545).

import assert from 'node:assert/strict';
import type { CommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { PlanReport } from '../../src/schemas/plan.ts';
import { fakeRecipe, fakeRecipes } from './fake-recipes.ts';

export const CLAIMED_REPO = 'acme/web';
const at = '2026-10-15T12:00:00.000Z';

/** The recipe the claimed batch is routed to: a plan and no pull request. */
export const claimedRecipes = fakeRecipes({
  pale: fakeRecipe({ steps: ['plan'], pullRequests: [] }),
});

const plan: PlanReport = {
  subOrders: [
    {
      id: 'api',
      title: 'Build api',
      repo: CLAIMED_REPO,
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

/** The ledger's record that the Brewery issue 20 is batch web-3's order. */
export const claimedOrderOpened: Extract<Event, { type: 'effect.applied' }> = {
  type: 'effect.applied',
  key: effectKey.encode({ batchId: 'web-3', effect: 'order.issue' }),
  result: 20,
};

/** Issues `command` to `log` and asserts it was accepted. */
export const issueAccepted = (
  log: CommandLog,
  command: Parameters<CommandLog['issue']>[0],
): void => {
  const decision = log.issue(command, new Date(at));
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
};

/**
 * Orders batch web-3, routes it to the plan recipe, runs its plan and approves it, as the intake and
 * the maintainer's command do: the batch is on tap, no Brewery issue recorded yet.
 */
export const approveClaimedPlan = (log: CommandLog): void => {
  issueAccepted(log, { kind: 'order', batchId: 'web-3', order: { issue: 3, repo: CLAIMED_REPO } });
  issueAccepted(log, {
    kind: 'route',
    batchId: 'web-3',
    recipe: 'pale',
    reason: 'label',
    source: 'label',
  });
  const ref = { batchId: 'web-3', stepId: 'plan', attempt: 1 };
  issueAccepted(log, { kind: 'record', event: { type: 'step.started', at, ...ref } });
  issueAccepted(log, { kind: 'finish', ...ref, ending: planned });
  issueAccepted(log, { kind: 'approve', batchId: 'web-3', by: 'grace', via: 'terminal' });
};
