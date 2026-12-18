// A walk-through planned again that files no order ends its batch on tap with nothing to review,
// though an attempt before it wrote a plan that was waiting for its review. Pure decisions on
// recorded events: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { plannedOrder } from '../helpers/stocktake-walk.ts';

const STEP = 'walk-through';
const BATCH = 'b1';
const now = new Date('2026-10-15T12:00:00.000Z');
const context: Context = {
  now,
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({ walk: fakeRecipe({ steps: [STEP], pullRequests: [] }) }),
};

const done = (more: Record<string, unknown>) => ({
  status: 'done',
  summary: 'Walked',
  assumptions: [],
  ...more,
});

const withOrder = done({
  subOrders: [plannedOrder('api')],
  decisions: [{ finding: 1, action: 'fix', order: 'api', why: 'one line' }],
});
const withNone = done({ decisions: [{ finding: 1, action: 'leave', why: 'one line' }] });

const ref = (attempt: number) => ({ batchId: BATCH, stepId: STEP, attempt });
const attemptOf = (attempt: number, retry: boolean): Event[] => [
  eventBuilders['step.scheduled']({
    ...ref(attempt),
    deadlineAt: '2026-10-15T13:00:00.000Z',
    ...(retry ? { retry } : {}),
  }),
  eventBuilders['step.started']({ ...ref(attempt), at: now.toISOString() }),
];

/** The walk-through's first attempt finished with a plan that waits for its review, and a second one runs. */
const planAgain = (): Event[] => [
  eventBuilders['batch.ordered']({
    batchId: BATCH,
    order: { issue: 12 },
    routeBy: '2026-12-31T00:00:00.000Z',
  }),
  recipeChosenBy.label({ batchId: BATCH, recipe: 'walk', reason: 'label' }),
  ...attemptOf(1, false),
  eventBuilders['step.finished']({
    ...ref(1),
    at: now.toISOString(),
    outcome: { kind: 'succeeded', output: JSON.parse(JSON.stringify(withOrder)) },
  }),
  ...attemptOf(2, true),
];

const finishing = (output: unknown) =>
  decide(
    fold(planAgain()),
    {
      kind: 'finish',
      ...ref(2),
      ending: { kind: 'succeeded', output: JSON.parse(JSON.stringify(output)) },
    },
    context,
  );

describe('a walk-through planned again', () => {
  it('goes on tap when the new plan files no order, with no review of the plan before it', () => {
    const decision = finishing(withNone);
    assert.equal(decision.kind, 'accepted');
    const types = decision.kind === 'accepted' ? decision.events.map(({ type }) => type) : [];
    assert.deepEqual(types, ['step.finished', 'batch.on_tap']);
  });

  it('waits for the review of its plan when the new plan files an order', () => {
    const decision = finishing(withOrder);
    assert.equal(decision.kind, 'accepted');
    const types = decision.kind === 'accepted' ? decision.events.map(({ type }) => type) : [];
    assert.deepEqual(types, ['step.finished', 'batch.stuck']);
  });
});
