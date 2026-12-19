// A rewind to a step the batch never reached, where the recipe's line has a parallel group or a step
// no step continues to (#1935): the work before the step decides, as it does on a plain line.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';

const now = new Date('2026-10-15T12:00:00.000Z');
const noon = now.toISOString();
const inAnHour = '2026-10-15T13:00:00.000Z';
const sha = 'a'.repeat(40);
const by = { by: 'octocat', via: 'comment' } as const;

const context: Context = {
  now,
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({
    // A group of two children between implement and wrap, and a step only a person's choice schedules.
    pint: fakeRecipe({
      steps: ['implement', 'taste', 'wrap', 'extra'],
      groups: { taste: ['taste-a', 'taste-b'] },
      chosen: { lauter: 'extra' },
    }),
  }),
};

const ordered = eventBuilders['batch.ordered']({
  batchId: 'b1',
  order: { issue: 100 },
  routeBy: '2026-12-31T00:00:00.000Z',
});
const chosen = recipeChosenBy.label({ batchId: 'b1', recipe: 'pint', reason: 'feature label' });

const ranTo = (stepId: string, kind: 'succeeded' | 'failed'): Event[] => [
  eventBuilders['step.scheduled']({ batchId: 'b1', stepId, attempt: 1, deadlineAt: inAnHour }),
  eventBuilders['step.started']({ at: noon, batchId: 'b1', stepId, attempt: 1 }),
  eventBuilders['step.finished']({
    at: noon,
    batchId: 'b1',
    stepId,
    attempt: 1,
    outcome:
      kind === 'succeeded'
        ? { kind, output: null }
        : { kind, retryable: false, reason: 'tests fail' },
  }),
];

const stuckOnImplement = eventBuilders['batch.stuck']({
  at: noon,
  batchId: 'b1',
  reason: { kind: 'deadline_passed', stepId: 'implement', deadlineAt: inAnHour },
  options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
  remindAt: '2026-10-17T12:00:00.000Z',
});

const rewindTo = (toStepId: string): Command => ({
  kind: 'rewind',
  batchId: 'b1',
  toStepId,
  shas: { 'acme/api': sha },
  ...by,
});

const scheduled = (stepId: string) =>
  eventBuilders['step.scheduled']({ batchId: 'b1', stepId, attempt: 1, deadlineAt: inAnHour });

const rewound = (toStepId: string) =>
  eventBuilders['batch.rewound']({ batchId: 'b1', toStepId, ...by, shas: { 'acme/api': sha } });

/** What the decider answers to a rewind of the batch after `events`. */
const answerTo = (events: Event[], toStepId: string) =>
  decide(fold([ordered, chosen, ...events, stuckOnImplement]), rewindTo(toStepId), context);

describe('decide rewind to a step the batch never reached, along a recipe with a group (#1935)', () => {
  it('runs a whole group again when the rewind goes to one of its children the batch never reached', () => {
    assert.deepStrictEqual(answerTo(ranTo('implement', 'succeeded'), 'taste-b'), {
      kind: 'accepted',
      events: [rewound('taste-b'), scheduled('taste-a'), scheduled('taste-b')],
    });
  });

  it('goes past a group whose children each succeeded', () => {
    const events = [
      ...ranTo('implement', 'succeeded'),
      ...ranTo('taste-a', 'succeeded'),
      ...ranTo('taste-b', 'succeeded'),
    ];
    assert.deepStrictEqual(answerTo(events, 'wrap'), {
      kind: 'accepted',
      events: [rewound('wrap'), scheduled('wrap')],
    });
  });

  it('refuses a step past a group one of whose children failed, naming the group', () => {
    const events = [
      ...ranTo('implement', 'succeeded'),
      ...ranTo('taste-a', 'succeeded'),
      ...ranTo('taste-b', 'failed'),
    ];
    const decision = answerTo(events, 'wrap');
    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
    assert.match(decision.kind === 'refused' ? decision.reason : '', /\btaste\b.*unfinished/);
  });

  it('refuses a step no step on the line continues to, as one the batch never scheduled', () => {
    assert.deepStrictEqual(answerTo(ranTo('implement', 'succeeded'), 'extra'), {
      kind: 'refused',
      reason: 'step extra of batch b1 was never scheduled',
    });
  });
});

describe('decide rewind to a step the batch never reached, past a human gate (#1935)', () => {
  // A gate's attempt succeeds at once, before a person has looked at the plan.
  const gated: Context = {
    ...context,
    recipes: fakeRecipes({
      pint: fakeRecipe({ steps: ['plan', 'approval', 'implement'], actions: { approval: 'gate' } }),
    }),
  };
  const answerPast = (events: Event[]) =>
    decide(fold([ordered, chosen, ...events, stuckOnImplement]), rewindTo('implement'), gated);
  const approvedAt = (attempt: number) =>
    eventBuilders['batch.approved']({ batchId: 'b1', stepId: 'approval', attempt });
  const planned = [...ranTo('plan', 'succeeded'), ...ranTo('approval', 'succeeded')];

  it('refuses a step past a gate no person approved, naming the gate', () => {
    const decision = answerPast(planned);
    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
    assert.equal(
      decision.kind === 'refused' ? decision.reason : '',
      'step implement was never reached and step approval, before it, is unfinished: rewind to approval or an earlier step',
    );
  });

  it('goes past a gate whose latest attempt a person approved', () => {
    assert.deepStrictEqual(answerPast([...planned, approvedAt(1)]), {
      kind: 'accepted',
      events: [rewound('implement'), scheduled('implement')],
    });
  });

  it('refuses a step past a gate whose approved attempt a later attempt of it replaced', () => {
    const again = eventBuilders['step.scheduled']({
      batchId: 'b1',
      stepId: 'approval',
      attempt: 2,
      deadlineAt: inAnHour,
    });
    const decision = answerPast([...planned, approvedAt(1), again]);
    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
    assert.match(decision.kind === 'refused' ? decision.reason : '', /step approval, before it/);
  });
});
