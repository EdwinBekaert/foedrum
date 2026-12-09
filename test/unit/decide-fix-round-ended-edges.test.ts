// What a batch whose fix round's pull request ended still schedules once, and refuses to stick on:
// the action alone for a parallel group, and the action for a route back to a skipped step.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import {
  checksFinished,
  firstHead,
  fixPullRequest,
  OPEN,
  openedOnTap,
  scheduled,
} from '../helpers/open-pull-request.ts';

const recipe = (more: Parameters<typeof fakeRecipe>[0]) =>
  ({
    now: new Date('2026-10-15T12:00:00.000Z'),
    reminderMs: 48 * hour,
    routingMs: hour,
    recipes: fakeRecipes({ ale: fakeRecipe(more) }),
  }) satisfies Context;

const route = {
  from: OPEN,
  why: 'pull_request',
  pullRequest: fixPullRequest,
  head: firstHead,
} as const;
const merged = eventBuilders['pull_request.ended']({
  batchId: 'b1',
  pullRequest: fixPullRequest,
  state: 'merged',
});
const started = (stepId: string, attempt: number): Event =>
  eventBuilders['step.started']({ batchId: 'b1', stepId, attempt });

/** What `command` schedules on `events`, as `step#attempt`. */
const scheduledBy = (events: Event[], command: Command, context: Context): string[] => {
  const decision = decide(fold(events), command, context);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  return decision.kind === 'accepted'
    ? decision.events.flatMap((event) =>
        event.type === 'step.scheduled' ? [`${event.stepId}#${event.attempt}`] : [],
      )
    : [];
};

describe('decide: the action of a batch whose fix round ended, at the edges', () => {
  it('schedules the action once when a step hands on to a parallel group', () => {
    const context = recipe({
      steps: ['plan', 'review', OPEN],
      groups: { review: ['security', 'style'] },
      actions: { [OPEN]: 'openPullRequest' },
      routes: { [OPEN]: { pull_request: 'plan' } },
      pullRequests: [],
    });
    const events = [
      ...openedOnTap(),
      checksFinished('b1', firstHead),
      scheduled('b1', 'plan', 2, route),
      started('plan', 2),
      merged,
    ];
    const finishing = {
      kind: 'finish',
      batchId: 'b1',
      stepId: 'plan',
      attempt: 2,
      ending: { kind: 'succeeded', output: null },
    } as const;
    assert.deepStrictEqual(scheduledBy(events, finishing, context), [`${OPEN}#2`]);
  });

  it('schedules the action when the route back leads to a step the batch skipped', () => {
    const context = recipe({
      steps: ['plan', 'implement', OPEN],
      skips: { plan: 'there is nothing to plan' },
      actions: { [OPEN]: 'openPullRequest' },
      routes: { [OPEN]: { pull_request: 'implement' }, implement: { failed: 'plan' } },
      pullRequests: [],
    });
    const events = [
      ...openedOnTap(),
      eventBuilders['step.skipped']({ batchId: 'b1', stepId: 'plan', when: 'x' }),
      checksFinished('b1', firstHead),
      scheduled('b1', 'implement', 1, route),
      started('implement', 1),
      merged,
    ];
    const failing = {
      kind: 'finish',
      batchId: 'b1',
      stepId: 'implement',
      attempt: 1,
      ending: { kind: 'failed', retryable: false, reason: 'tests fail' },
    } as const;
    assert.deepStrictEqual(scheduledBy(events, failing, context), [`${OPEN}#2`]);
  });
});
