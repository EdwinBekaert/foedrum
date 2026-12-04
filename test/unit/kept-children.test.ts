// The children of a parallel group a round back keeps and those it runs again (ADR 0357, ADR 0545).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';

const now = new Date('2026-10-15T12:00:00.000Z');
const earlier = '2026-10-15T11:00:00.000Z';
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

const scheduled = (stepId: string, attempt = 1, deadlineAt = earlier) =>
  ({ type: 'step.scheduled', batchId: 'b1', stepId, attempt, deadlineAt }) as const;
const started = (stepId: string, attempt = 1): Event => ({
  type: 'step.started',
  at: '2026-10-15T12:00:00.000Z',
  batchId: 'b1',
  stepId,
  attempt,
});
const finished = (stepId: string, outcome: StepOutcome, attempt = 1): Event => ({
  type: 'step.finished',
  at: '2026-10-15T12:00:00.000Z',
  batchId: 'b1',
  stepId,
  attempt,
  outcome,
});
const approval = (findings: Finding[]): StepOutcome => ({
  kind: 'succeeded',
  output: { status: 'done', summary: 'Approve', assumptions: [], verdict: 'approve', findings },
});
type Finding = { file: string; line: number; severity: string; why: string; introduced: boolean };
const minor: Finding = {
  file: 'src/wait.ts',
  line: 3,
  severity: 'minor',
  why: 'a nit',
  introduced: true,
};
const asksChanges = {
  kind: 'failed',
  retryable: false,
  reason: 'blocked (findings): the Taster asks for changes: a missing deadline',
} as const;

/** Round 1: correctness approved with `findings`, security asked for changes; implement runs again. */
const sentBack = (findings: Finding[]): Event[] => [
  { type: 'batch.ordered', batchId: 'b1', order: { issue: 100 }, routeBy: inAnHour },
  {
    type: 'batch.recipe_chosen',
    batchId: 'b1',
    recipe: 'flight',
    reason: 'lens label',
    source: 'label',
  },
  scheduled('implement'),
  started('implement'),
  finished('implement', { kind: 'succeeded', output: null }),
  scheduled('correctness'),
  scheduled('security'),
  started('correctness'),
  started('security'),
  finished('correctness', approval(findings)),
  finished('security', asksChanges),
  { ...scheduled('implement', 2), route: { from: 'security', why: 'findings' } },
  started('implement', 2),
];

const implemented = {
  kind: 'finish',
  batchId: 'b1',
  stepId: 'implement',
  attempt: 2,
  ending: { kind: 'succeeded', output: null },
} as const;

describe('the children a parallel group runs again after a round back (ADR 0545)', () => {
  it('runs a child again that approved with a minor finding the round answered', () => {
    assert.deepStrictEqual(decide(fold(sentBack([minor])), implemented, context), {
      kind: 'accepted',
      events: [
        finished('implement', { kind: 'succeeded', output: null }, 2),
        { ...scheduled('correctness', 2, inAnHour) },
        { ...scheduled('security', 2, inAnHour) },
      ],
    });
  });

  it('leaves out a child that approved with no finding: regression test', () => {
    assert.deepStrictEqual(decide(fold(sentBack([])), implemented, context), {
      kind: 'accepted',
      events: [
        finished('implement', { kind: 'succeeded', output: null }, 2),
        { ...scheduled('security', 2, inAnHour) },
      ],
    });
  });
});
