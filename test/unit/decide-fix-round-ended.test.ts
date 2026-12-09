// A batch whose fix round's pull request ended schedules the openPullRequest action and no other
// step: the fix round runs no further than its action, which pushes nothing and puts the batch on
// tap (docs/design/intake/open-pull-requests.md).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { batchState } from '../../src/engine/batch-state.ts';
import { breweryCloseEffects } from '../../src/engine/brewery-closes.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event, StuckReason } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import {
  checksFinished,
  firstHead,
  fixPullRequest,
  OPEN,
  openedOnTap,
  orderedWith,
  scheduled,
  step,
} from '../helpers/open-pull-request.ts';

const context: Context = {
  now: new Date('2026-10-15T12:00:00.000Z'),
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({
    ale: fakeRecipe({
      steps: ['plan', 'implement', OPEN],
      actions: { [OPEN]: 'openPullRequest' },
      routes: { [OPEN]: { pull_request: 'plan' }, implement: { failed: 'plan' } },
      pullRequests: [],
    }),
  }),
};
const by = { by: 'octocat', via: 'comment' } as const;
const other = 'https://github.com/acme/web/pull/8';
const merged = 'merged';

const started = (stepId: string, attempt: number): Event =>
  eventBuilders['step.started']({ batchId: 'b1', stepId, attempt });
const succeeded = (stepId: string, attempt: number): Event =>
  eventBuilders['step.finished']({
    batchId: 'b1',
    stepId,
    attempt,
    outcome: { kind: 'succeeded', output: null },
  });
const ended = (state: 'merged' | 'closed', pullRequest = fixPullRequest): Event =>
  eventBuilders['pull_request.ended']({ batchId: 'b1', pullRequest, state });
const stuckOn = (reason: StuckReason): Event =>
  eventBuilders['batch.stuck']({
    batchId: 'b1',
    reason,
    options:
      reason.kind === 'needs_input'
        ? ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel']
        : ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
    remindAt: '2026-10-17T12:00:00.000Z',
  });
const route = (pullRequest = fixPullRequest) =>
  ({ from: OPEN, why: 'pull_request', pullRequest, head: firstHead }) as const;

/** Batch b1 on tap with its pull request, whose checks failed: round 2 brews plan, sent back. */
const sentBack: Event[] = [
  ...openedOnTap(),
  checksFinished('b1', firstHead),
  scheduled('b1', 'plan', 2, route()),
  started('plan', 2),
];
/** The same round, after plan finished: implement runs. */
const atImplement: Event[] = [
  ...sentBack,
  succeeded('plan', 2),
  scheduled('b1', 'implement', 1),
  started('implement', 1),
];
const blocked: StuckReason = {
  kind: 'blocked',
  stepId: 'plan',
  blockerKind: 'environment',
  summary: 'CI is down',
};

/** What `decided` schedules, as `step#attempt`; a refusal says why instead. */
const scheduledBy = (events: Event[], command: Command): string[] => {
  const decision = decide(fold(events), command, context);
  if (decision.kind === 'refused') return [`refused: ${decision.reason}`];
  return decision.events.flatMap((event) =>
    event.type === 'step.scheduled' ? [`${event.stepId}#${event.attempt}`] : [],
  );
};

const finish = (
  stepId: string,
  attempt: number,
  ending: Extract<Command, { kind: 'finish' }>['ending'],
) => ({ kind: 'finish', batchId: 'b1', stepId, attempt, ending }) as const;
const planSucceeds = finish('plan', 2, { kind: 'succeeded', output: null });

describe('decide: a batch whose fix round ended schedules the action only', () => {
  it("a step that succeeds after the fix round's pull request merged schedules the open-pull-request action next", () => {
    assert.deepStrictEqual(scheduledBy([...sentBack, ended('merged')], planSucceeds), [
      `${OPEN}#2`,
    ]);
  });

  it('a step that succeeds after a pull request closed schedules the action too', () => {
    assert.deepStrictEqual(scheduledBy([...sentBack, ended('closed')], planSucceeds), [
      `${OPEN}#2`,
    ]);
  });

  it("a route back after the fix round's pull request merged schedules the action, not the route's step", () => {
    const failing = finish('implement', 1, {
      kind: 'failed',
      retryable: false,
      reason: 'tests fail',
    });
    assert.deepStrictEqual(scheduledBy([...atImplement, ended('merged')], failing), [`${OPEN}#2`]);
  });

  it("a retry after the fix round's pull request closed schedules the action", () => {
    const failing = finish('plan', 2, { kind: 'failed', retryable: true, reason: 'tests fail' });
    assert.deepStrictEqual(scheduledBy([...sentBack, ended('closed')], failing), [`${OPEN}#2`]);
  });

  describe("a person's command from Stuck, after the pull request ended", () => {
    const stuck: Event[] = [...sentBack, ended(merged), stuckOn(blocked)];

    it('a retry schedules the action', () => {
      assert.deepStrictEqual(scheduledBy(stuck, { kind: 'retry', batchId: 'b1', ...by }), [
        `${OPEN}#2`,
      ]);
    });

    it('an answer schedules the action', () => {
      const question = {
        q: 'Keep it?',
        options: ['yes', 'no'],
        recommended: 'yes',
        whyBlocking: 'x',
      };
      const asking: Event[] = [
        ...sentBack,
        ended(merged),
        stuckOn({ kind: 'needs_input', stepId: 'plan', questions: [question] }),
      ];
      const answer = {
        kind: 'answer',
        batchId: 'b1',
        ...by,
        answers: [{ q: 'Keep it?', answer: 'yes' }],
      } as const;
      assert.deepStrictEqual(scheduledBy(asking, answer), [`${OPEN}#2`]);
    });

    it('a skip schedules the action, not the step after the skipped one', () => {
      assert.deepStrictEqual(scheduledBy(stuck, { kind: 'skip', batchId: 'b1', ...by }), [
        `${OPEN}#2`,
      ]);
    });

    it('a rewind schedules the action, not the step it rewinds to', () => {
      const rewind = {
        kind: 'rewind',
        batchId: 'b1',
        ...by,
        toStepId: 'plan',
        shas: { 'acme/api': 'a'.repeat(40) },
      } as const;
      assert.deepStrictEqual(scheduledBy(stuck, rewind), [`${OPEN}#2`]);
    });
  });

  it('a batch sent back from a pull request that is still open schedules its next step as before', () => {
    assert.deepStrictEqual(scheduledBy(sentBack, planSucceeds), ['implement#1']);
  });

  it('a batch sent back from two pull requests, one of them still open, schedules its next step as before', () => {
    const onTap = eventBuilders['batch.on_tap']({
      batchId: 'b1',
      pullRequests: [fixPullRequest, other],
    });
    // Round 2 went back from the first pull request, which merged; round 3 from the second, which
    // is open: the fix round is not over.
    const events: Event[] = [
      ...orderedWith('b1', 'ale'),
      scheduled('b1', 'plan', 1),
      ...step('b1', 'plan', 1),
      onTap,
      scheduled('b1', 'plan', 2, route()),
      ...step('b1', 'plan', 2),
      onTap,
      scheduled('b1', 'plan', 3, route(other)),
      started('plan', 3),
      ended('merged'),
    ];
    const finishing = finish('plan', 3, { kind: 'succeeded', output: null });
    assert.deepStrictEqual(scheduledBy(events, finishing), ['implement#1']);
  });

  it("a batch whose fix round's pull request merged ends on tap with that pull request merged, and its Brewery issue's close is due", () => {
    const rounded: Event[] = [...sentBack, ended('merged')];
    const first = decide(fold(rounded), planSucceeds, context);
    assert.equal(first.kind, 'accepted');
    const afterPlan = [...rounded, ...(first.kind === 'accepted' ? first.events : [])];
    assert.deepStrictEqual(
      afterPlan
        .flatMap((event) => (event.type === 'step.scheduled' ? [event.stepId] : []))
        .slice(-1),
      [OPEN],
    );
    const action = finish(OPEN, 2, { kind: 'succeeded', output: { pullRequest: fixPullRequest } });
    const second = decide(fold([...afterPlan, started(OPEN, 2)]), action, context);
    assert.equal(second.kind, 'accepted');
    const state = fold([
      ...afterPlan,
      started(OPEN, 2),
      ...(second.kind === 'accepted' ? second.events : []),
    ]);
    const batch = state.batches.get('b1');
    assert.ok(batch);
    assert.deepStrictEqual(batch.lane, { kind: 'on_tap', pullRequests: [fixPullRequest] });
    assert.deepStrictEqual(batchState(batch), {
      kind: 'done',
      how: { kind: 'pull_requests', merged: [fixPullRequest], closed: [] },
    });
    const unused = async (): Promise<never> => assert.fail('no issue is read');
    const closes = breweryCloseEffects({
      marks: {
        findComment: unused,
        comment: unused,
        issueState: unused,
        setIssueState: unused,
      },
      brewery: 'alice/brewery',
      login: 'alice',
    });
    assert.deepStrictEqual(closes.due(state, 'b1'), [
      { batchId: 'b1', effect: 'close.comment' },
      { batchId: 'b1', effect: 'close.issue' },
    ]);
  });
});
