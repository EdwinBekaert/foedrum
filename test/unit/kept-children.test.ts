// The children of a parallel group a round back keeps and those it runs again (ADR 0357, ADR 0547).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import {
  approvalOutcome,
  asksChangesOutcome,
  finishedEvent,
  minorFinding,
  scheduledEvent,
  startedEvent,
  type TasterFinding,
} from '../helpers/step-events.ts';

const now = new Date('2026-10-15T12:00:00.000Z');
const inAnHour = '2026-10-15T13:00:00.000Z';

// Both children route back to implement, two rounds in all.
const context: Context = {
  now,
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({
    flight: fakeRecipe({
      steps: ['implement', 'tasting', 'polish'],
      groups: { tasting: ['correctness', 'security'] },
      routes: { correctness: { findings: 'implement' }, security: { findings: 'implement' } },
      maxRounds: 2,
    }),
  }),
};

/** Round 1: correctness approved with `findings`, security asked for changes; implement runs again. */
const sentBack = (findings: TasterFinding[]): Event[] => [
  { type: 'batch.ordered', batchId: 'b1', order: { issue: 100 }, routeBy: inAnHour },
  {
    type: 'batch.recipe_chosen',
    batchId: 'b1',
    recipe: 'flight',
    reason: 'lens label',
    source: 'label',
  },
  scheduledEvent('implement'),
  startedEvent('implement'),
  finishedEvent('implement', { kind: 'succeeded', output: null }),
  scheduledEvent('correctness'),
  scheduledEvent('security'),
  startedEvent('correctness'),
  startedEvent('security'),
  finishedEvent('correctness', approvalOutcome(findings)),
  finishedEvent('security', asksChangesOutcome),
  { ...scheduledEvent('implement', 2), route: { from: 'security', why: 'findings' } },
  startedEvent('implement', 2),
];

const implemented = {
  kind: 'finish',
  batchId: 'b1',
  stepId: 'implement',
  attempt: 2,
  ending: { kind: 'succeeded', output: null },
} as const;

describe('the children a parallel group runs again after a round back (ADR 0547)', () => {
  it('runs a child again that approved with a minor finding the round answered', () => {
    assert.deepStrictEqual(decide(fold(sentBack([minorFinding])), implemented, context), {
      kind: 'accepted',
      events: [
        finishedEvent('implement', { kind: 'succeeded', output: null }, 2),
        scheduledEvent('correctness', 2, inAnHour),
        scheduledEvent('security', 2, inAnHour),
      ],
    });
  });

  it('leaves out a child that approved with no finding: regression test', () => {
    assert.deepStrictEqual(decide(fold(sentBack([])), implemented, context), {
      kind: 'accepted',
      events: [
        finishedEvent('implement', { kind: 'succeeded', output: null }, 2),
        scheduledEvent('security', 2, inAnHour),
      ],
    });
  });
});
