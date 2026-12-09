// A parallel group whose children are cancelled or finish after the fix round's pull request ended:
// the action is scheduled once, when the last of them has ended (ADR 1690).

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
  step,
} from '../helpers/open-pull-request.ts';

const context = {
  now: new Date('2026-10-15T12:00:00.000Z'),
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({
    ale: fakeRecipe({
      steps: ['plan', 'review', OPEN],
      groups: { review: ['security', 'style'] },
      actions: { [OPEN]: 'openPullRequest' },
      routes: { [OPEN]: { pull_request: 'plan' } },
      pullRequests: [],
    }),
  }),
} satisfies Context;

const route = {
  from: OPEN,
  why: 'pull_request',
  pullRequest: fixPullRequest,
  head: firstHead,
} as const;
const started = (stepId: string): Event =>
  eventBuilders['step.started']({ batchId: 'b1', stepId, attempt: 1 });
const cancelledStyle = eventBuilders['step.finished']({
  batchId: 'b1',
  stepId: 'style',
  attempt: 1,
  outcome: { kind: 'cancelled' },
});

/** The group's two children running when the pull request merged. */
const merged: Event[] = [
  ...openedOnTap(),
  checksFinished('b1', firstHead),
  scheduled('b1', 'plan', 2, route),
  ...step('b1', 'plan', 2),
  scheduled('b1', 'security', 1),
  scheduled('b1', 'style', 1),
  started('security'),
  started('style'),
  eventBuilders['pull_request.ended']({
    batchId: 'b1',
    pullRequest: fixPullRequest,
    state: 'merged',
  }),
];

/** What `command` schedules on `events`, as `step#attempt`. */
const scheduledBy = (events: Event[], command: Command): string[] => {
  const decision = decide(fold(events), command, context);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  return decision.kind === 'accepted'
    ? decision.events.flatMap((event) =>
        event.type === 'step.scheduled' ? [`${event.stepId}#${event.attempt}`] : [],
      )
    : [];
};

const finishing = (
  stepId: string,
  ending: Extract<Command, { kind: 'finish' }>['ending'],
): Command => ({ kind: 'finish', batchId: 'b1', stepId, attempt: 1, ending });

describe('decide: a parallel group after the fix round ended', () => {
  it('schedules nothing when a child is cancelled while its sibling still runs', () => {
    const cancelled = finishing('style', { kind: 'cancelled' });
    assert.deepStrictEqual(scheduledBy(merged, cancelled), []);
  });

  it('schedules the action when the running sibling succeeds after a child was cancelled', () => {
    const succeeded = finishing('security', { kind: 'succeeded', output: null });
    assert.deepStrictEqual(scheduledBy([...merged, cancelledStyle], succeeded), [`${OPEN}#2`]);
  });

  it('schedules the action once when the last of two cancelled children ends', () => {
    const cancelled = finishing('security', { kind: 'cancelled' });
    assert.deepStrictEqual(scheduledBy([...merged, cancelledStyle], cancelled), [`${OPEN}#2`]);
  });
});
