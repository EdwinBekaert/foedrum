// A parallel group of Stocktakers has no route (ADR 0625b): the batch goes on once every child
// succeeded, and a child that ends any other way ends the batch for a person, never hangs the group
// (ADR 1752). Pure: the group runs through the decider.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';

const at = '2026-10-15T12:00:00.000Z';
const context: Context = {
  now: new Date(at),
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({
    survey: fakeRecipe({
      steps: ['stocktaking', 'refute'],
      groups: { stocktaking: ['security', 'dead-code'] },
      pullRequests: [],
    }),
  }),
};
const ref = (stepId: string) => ({ batchId: 'b1', stepId, attempt: 1 });

const base: Event[] = [
  eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 }, routeBy: at }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'survey', reason: 'label' }),
  eventBuilders['step.scheduled']({ ...ref('security'), deadlineAt: at }),
  eventBuilders['step.scheduled']({ ...ref('dead-code'), deadlineAt: at }),
  eventBuilders['step.started']({ at, ...ref('security') }),
  eventBuilders['step.started']({ at, ...ref('dead-code') }),
];

const decided = (events: readonly Event[], command: Command): Event[] => {
  const decision = decide(fold(events), command, context);
  assert.ok(decision.kind === 'accepted', JSON.stringify(decision));
  return [...events, ...decision.events];
};
const finish = (
  stepId: string,
  ending: Extract<Command, { kind: 'finish' }>['ending'],
): Command => ({
  kind: 'finish',
  ...ref(stepId),
  ending,
});
const succeeded = { kind: 'succeeded', output: null } as const;
const scheduledAfter = (events: readonly Event[]) =>
  events
    .slice(base.length)
    .flatMap((event) =>
      event.type === 'step.scheduled' ? [`${event.stepId}#${event.attempt}`] : [],
    );
const laneOf = (events: readonly Event[]) => fold(events).batches.get('b1')?.lane;

describe('decide: a parallel group of Stocktakers with no route (ADR 0625b)', () => {
  it('goes on to the step after the group once every child succeeded', () => {
    const events = decided(
      decided(base, finish('security', succeeded)),
      finish('dead-code', succeeded),
    );
    assert.deepStrictEqual(scheduledAfter(events), ['refute#1']);
  });

  it('waits for the sibling of a child that succeeded', () => {
    const events = decided(base, finish('security', succeeded));
    assert.deepStrictEqual(scheduledAfter(events), []);
    assert.equal(laneOf(events)?.kind, 'brewing');
  });

  it('ends the batch Stuck when a child is blocked, schedules nothing after the group, and names that child', () => {
    const blocked = finish('dead-code', {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: 'the checkout is unreadable',
    });
    const events = decided(decided(base, finish('security', succeeded)), blocked);
    assert.deepStrictEqual(scheduledAfter(events), []);
    const lane = laneOf(events);
    assert.ok(lane?.kind === 'stuck' && lane.reason.kind === 'blocked', JSON.stringify(lane));
    assert.equal(lane.reason.stepId, 'dead-code');
  });

  it('ends the batch Stuck for a child blocked on findings too, as no route takes them', () => {
    const blocked = finish('security', {
      kind: 'blocked',
      blockerKind: 'findings',
      summary: 'the Stocktaker blocked',
    });
    const events = decided(base, blocked);
    assert.deepStrictEqual(scheduledAfter(events), []);
    const lane = laneOf(events);
    assert.ok(lane?.kind === 'stuck' && lane.reason.kind === 'blocked', JSON.stringify(lane));
    assert.equal(lane.reason.stepId, 'security');
  });
});
