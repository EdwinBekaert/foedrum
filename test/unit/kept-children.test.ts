// The children of a parallel group a round back keeps and those it runs again.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import {
  approvalOutcome,
  asksChangesOutcome,
  minorFinding,
  type TasterFinding,
} from '../helpers/step-events.ts';

const now = new Date('2026-10-15T12:00:00.000Z');
const inAnHour = '2026-10-15T13:00:00.000Z';
const anHourAgo = '2026-10-15T11:00:00.000Z';

const scheduled = (stepId: string, attempt = 1, deadlineAt = anHourAgo) =>
  eventBuilders['step.scheduled']({ stepId, attempt, deadlineAt });
const started = (stepId: string, attempt = 1) => eventBuilders['step.started']({ stepId, attempt });
const implementedAt = (attempt: number) =>
  eventBuilders['step.finished']({
    stepId: 'implement',
    attempt,
    outcome: { kind: 'succeeded', output: null },
  });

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
  eventBuilders['batch.ordered']({ order: { issue: 100 }, routeBy: inAnHour }),
  recipeChosenBy.label({ recipe: 'flight', reason: 'lens label' }),
  scheduled('implement'),
  started('implement'),
  implementedAt(1),
  scheduled('correctness'),
  scheduled('security'),
  started('correctness'),
  started('security'),
  eventBuilders['step.finished']({ stepId: 'correctness', outcome: approvalOutcome(findings) }),
  eventBuilders['step.finished']({ stepId: 'security', outcome: asksChangesOutcome }),
  eventBuilders['step.scheduled']({
    stepId: 'implement',
    attempt: 2,
    deadlineAt: anHourAgo,
    route: { from: 'security', why: 'findings' },
  }),
  started('implement', 2),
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
        implementedAt(2),
        scheduled('correctness', 2, inAnHour),
        scheduled('security', 2, inAnHour),
      ],
    });
  });

  it('leaves out a child that approved with no finding: regression test', () => {
    assert.deepStrictEqual(decide(fold(sentBack([])), implemented, context), {
      kind: 'accepted',
      events: [implementedAt(2), scheduled('security', 2, inAnHour)],
    });
  });
});
