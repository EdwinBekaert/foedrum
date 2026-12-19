// A rewind to a step the batch never reached, where the recipe's line has a parallel group or a step
// no step continues to (#1935): the work before the step decides, as it does on a plain line.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { ONLY_WHEN_SENT } from '../../src/engine/recipes.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import {
  answerTo,
  chosen,
  inAnHour,
  now,
  ordered,
  ranTo,
  rewindTo,
  rewound,
  scheduled,
  stuckOnImplement,
} from '../helpers/rewind-command.ts';

const contextOf = (recipe: Parameters<typeof fakeRecipe>[0]): Context => ({
  now,
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({ pint: fakeRecipe(recipe) }),
});

describe('decide rewind to a step the batch never reached, along a recipe with a group (#1935)', () => {
  // A group of two children between implement and wrap, and a step only a person's choice schedules.
  const context = contextOf({
    steps: ['implement', 'taste', 'wrap', 'extra'],
    groups: { taste: ['taste-a', 'taste-b'] },
    chosen: { lauter: 'extra' },
  });

  it('runs a whole group again when the rewind goes to one of its children the batch never reached', () => {
    assert.deepStrictEqual(answerTo(context, ranTo('implement', 'succeeded'), 'taste-b'), {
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
    assert.deepStrictEqual(answerTo(context, events, 'wrap'), {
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
    const decision = answerTo(context, events, 'wrap');
    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
    assert.match(decision.kind === 'refused' ? decision.reason : '', /\btaste\b.*unfinished/);
  });

  it('refuses a step no step on the line continues to, as one the batch never scheduled', () => {
    assert.deepStrictEqual(answerTo(context, ranTo('implement', 'succeeded'), 'extra'), {
      kind: 'refused',
      reason: 'step extra of batch b1 was never scheduled',
    });
  });
});

describe('decide rewind to a step the batch never reached, past a step only a route sends the batch to (#1935)', () => {
  const blended = contextOf({
    steps: ['implement', 'blend', 'wrap'],
    skips: { blend: ONLY_WHEN_SENT },
  });
  const answerPast = (events: Event[]) =>
    answerTo(blended, [...ranTo('implement', 'succeeded'), ...events], 'wrap');
  // A route sent the batch to blend, and its attempt ended as `kind`.
  const sentToBlend = (kind: 'succeeded' | 'failed'): Event[] => [
    eventBuilders['step.scheduled']({
      batchId: 'b1',
      stepId: 'blend',
      attempt: 1,
      deadlineAt: inAnHour,
      route: { from: 'implement', why: 'failed' },
    }),
    ...ranTo('blend', kind).slice(1),
  ];

  it('counts a step no route sent the batch to as passed over', () => {
    assert.deepStrictEqual(answerPast([]), {
      kind: 'accepted',
      events: [rewound('wrap'), scheduled('wrap')],
    });
  });

  it('refuses a step past one a route sent the batch to and whose attempt failed, naming it', () => {
    const decision = answerPast(sentToBlend('failed'));
    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
    assert.equal(
      decision.kind === 'refused' ? decision.reason : '',
      'step wrap was never reached and step blend, before it, is unfinished: rewind to blend or an earlier step',
    );
  });

  it('goes past one a route sent the batch to and whose attempt succeeded', () => {
    assert.deepStrictEqual(answerPast(sentToBlend('succeeded')), {
      kind: 'accepted',
      events: [rewound('wrap'), scheduled('wrap')],
    });
  });
});

describe('decide rewind to a step the batch never reached, past a human gate (#1935)', () => {
  // A gate's attempt succeeds at once, before a person has looked at the plan.
  const gated = contextOf({
    steps: ['plan', 'approval', 'implement'],
    actions: { approval: 'gate' },
  });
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
