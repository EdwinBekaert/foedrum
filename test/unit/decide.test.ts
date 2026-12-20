import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { check } from '../../src/engine/admit.ts';
import {
  type Command,
  type Context,
  decide,
  type Ending,
  type RecordedEvent,
  stuckOptions,
} from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold, type Lane, type State } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type {
  Event,
  OrderRef,
  StuckOption,
  StuckReason,
  WaitCondition,
} from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import { baselineRecord, withBaselines } from '../helpers/baselines.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { attemptReadEvent, eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { findingsStopEvents, findingsStopReason } from '../helpers/findings-stop.ts';
import {
  baseChecked,
  baseTip,
  checksFinished,
  checksPending,
  failedCheck,
  firstHead,
  fixPullRequest,
  fixRound,
  OPEN,
  openedOnTap,
  passedCheck,
  secondHead,
} from '../helpers/open-pull-request.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { stored } from '../helpers/stored-finding.ts';

const day = 24 * hour;
const now = new Date('2026-10-15T12:00:00.000Z');
const inAnHour = '2026-10-15T13:00:00.000Z';
/** `now` as the events write it. */
const atNow = now.toISOString();
const inTwoDays = '2026-10-17T12:00:00.000Z';
const pullRequest = 'https://github.com/acme/api/pull/7';
const sha = 'a'.repeat(40);
const question = {
  q: 'Keep the v1 endpoint?',
  options: ['keep', 'remove'],
  recommended: 'keep',
  whyBlocking: 'Removing it breaks the mobile app',
};
const all = ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'] as const;
const withoutAnswer = ['retry', 'skip', 'recipe', 'rewind', 'cancel'] as const;

const context: Context = {
  now,
  reminderMs: 2 * day,
  routingMs: hour,
  recipes: fakeRecipes({
    pint: fakeRecipe({
      steps: ['plan', 'implement', 'green'],
      checks: ['green'],
      routes: { green: { failed: 'implement' }, implement: { findings: 'plan' } },
      pullRequests: [pullRequest],
    }),
    nip: fakeRecipe({ steps: ['patch'], pullRequests: [pullRequest] }),
    // Its one step's answer chooses the recipe.
    'mash-in': fakeRecipe({ steps: ['innkeep'], chooses: ['innkeep'] }),
    // A recipe that plans: its choice records the type mash.
    wort: fakeRecipe({ type: 'mash', steps: ['plan'], pullRequests: [] }),
  }),
};
const by = { by: 'octocat', via: 'comment' } as const;

/** The fields of a `step.scheduled` a test sets beside its step, attempt and deadline. */
type ScheduledMarks = Partial<
  Pick<Extract<Event, { type: 'step.scheduled' }>, 'retry' | 'answered' | 'route'>
>;

const ordered = eventBuilders['batch.ordered']({
  batchId: 'b1',
  order: { issue: 100 },
  routeBy: '2026-12-31T00:00:00.000Z',
});
const chosen = (recipe = 'pint') =>
  recipeChosenBy.label({ batchId: 'b1', recipe, reason: 'feature label' });
const scheduled = (
  stepId: string,
  attempt = 1,
  deadlineAt = '2026-10-15T11:00:00.000Z',
  marks: ScheduledMarks = {},
) => eventBuilders['step.scheduled']({ batchId: 'b1', stepId, attempt, deadlineAt, ...marks });
const started = (stepId: string, attempt = 1) =>
  eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', batchId: 'b1', stepId, attempt });
/** `stepId`'s attempt finished at noon with `outcome`. */
const finishedAtNoon = (stepId: string, attempt: number, outcome: StepOutcome) =>
  eventBuilders['step.finished']({
    at: '2026-10-15T12:00:00.000Z',
    batchId: 'b1',
    stepId,
    attempt,
    outcome,
  });
/** `stepId`'s attempt finished with `outcome`, as the engine records it `now`. */
const finishedNow = (stepId: string, attempt: number, outcome: StepOutcome) =>
  eventBuilders['step.finished']({ batchId: 'b1', stepId, attempt, at: atNow, outcome });
const failed = (stepId: string, attempt: number) =>
  finishedAtNoon(stepId, attempt, { kind: 'failed', retryable: true, reason: 'tests fail' });
/** Batch b1 brewing `recipe`, with `stepId` at `attempt` running and the earlier attempts failed. */
const brewing = (stepId = 'plan', attempt = 1, recipe = 'pint'): Event[] => [
  ordered,
  chosen(recipe),
  ...Array.from({ length: attempt - 1 }, (_, i) => [
    scheduled(stepId, i + 1),
    started(stepId, i + 1),
    failed(stepId, i + 1),
  ]).flat(),
  scheduled(stepId, attempt),
  started(stepId, attempt),
];
const stuckEvent = (reason: StuckReason, options: readonly StuckOption[] = all) =>
  eventBuilders['batch.stuck']({
    at: '2026-10-15T12:00:00.000Z',
    batchId: 'b1',
    reason,
    options: [...options],
    remindAt: '2026-10-16T12:00:00.000Z',
  });
const needsInput: StuckReason = { kind: 'needs_input', stepId: 'plan', questions: [question] };
const stuck = (reason: StuckReason = needsInput, options: readonly StuckOption[] = all) => [
  ...brewing(),
  stuckEvent(reason, options),
];
const merge: WaitCondition = { kind: 'merge', pullRequest };
const conditioning: Event[] = [
  ordered,
  eventBuilders['batch.waiting']({
    batchId: 'b1',
    on: merge,
    remindAt: '2026-10-15T11:00:00.000Z',
  }),
];
/** Batch b1 on tap with `pullRequests`. */
const onTapWith = (pullRequests: string[]) =>
  eventBuilders['batch.on_tap']({ batchId: 'b1', pullRequests });
const onTap: Event[] = [
  ...brewing(),
  finishedAtNoon('plan', 1, { kind: 'succeeded', output: null }),
  onTapWith([pullRequest]),
];
const cancelled: Event[] = [
  ...brewing(),
  eventBuilders['batch.cancelled']({
    at: '2026-10-15T12:00:00.000Z',
    batchId: 'b1',
    by: 'octocat',
    via: 'plugin',
  }),
];
/** A log that leaves batch b1 in each lane. */
const lanes: Record<Lane['kind'], Event[]> = {
  ordered: [ordered],
  brewing: brewing(),
  conditioning,
  stuck: stuck(),
  on_tap: onTap,
  cancelled,
};

const accepts = (events: Event[], command: Command, expected: Event[]): void => {
  assert.deepStrictEqual(decide(fold(events), command, context), {
    kind: 'accepted',
    events: expected,
  });
};
const refuses = (events: Event[] | State, command: Command, reason: RegExp): void => {
  const decision = decide(Array.isArray(events) ? fold(events) : events, command, context);
  assert.equal(decision.kind, 'refused', JSON.stringify(decision));
  assert.match(decision.kind === 'refused' ? decision.reason : '', reason);
};
const otherLanes = (...allowed: Lane['kind'][]) =>
  Object.entries(lanes).filter(([lane]) => !allowed.includes(lane as Lane['kind']));

const stuckOn = (
  reason: StuckReason,
  options: readonly StuckOption[] = reason.kind === 'needs_input' ? all : withoutAnswer,
) =>
  eventBuilders['batch.stuck']({
    batchId: 'b1',
    reason,
    options: [...options],
    remindAt: inTwoDays,
    at: atNow,
  });
const next = (stepId: string, attempt = 1, marks: ScheduledMarks = {}) =>
  scheduled(stepId, attempt, inAnHour, marks);
/** An attempt scheduled because the one before it failed: a retry. */
const retried = (stepId: string, attempt: number) => next(stepId, attempt, { retry: true });
/** The `batch.resumed` of a human's `action`, by octocat from a comment. */
const resumed = (action: Extract<Event, { type: 'batch.resumed' }>['action']) =>
  eventBuilders['batch.resumed']({ batchId: 'b1', ...by, action });

describe('stuckOptions', () => {
  it('offers answer only when the batch waits for answers', () => {
    assert.deepStrictEqual(stuckOptions(needsInput), [...all]);
  });

  const others: StuckReason[] = [
    { kind: 'blocked', stepId: 'plan', blockerKind: 'environment', summary: 'CI is down' },
    { kind: 'attempts_exhausted', stepId: 'plan', attempts: 2, lastReason: 'tests fail' },
    { kind: 'deadline_passed', stepId: 'plan', deadlineAt: inAnHour },
    { kind: 'waiting_for_session', stepId: 'plan' },
    {
      kind: 'stalled',
      stepId: 'plan',
      lastProgressAt: '2026-10-15T11:40:00.000Z',
      turnsWithoutProgress: 60,
    },
  ];
  for (const reason of others) {
    it(`offers every option but answer for ${reason.kind}`, () => {
      assert.deepStrictEqual(stuckOptions(reason), [...withoutAnswer]);
    });
  }
});

describe('decide', () => {
  it('refuses a command for a batch that was never ordered', () => {
    refuses([], { kind: 'cancel', batchId: 'b1', ...by }, /batch b1 was never ordered/);
  });
});

describe('decide record', () => {
  it('appends the event', () => {
    const observed: RecordedEvent = eventBuilders['release.observed']({
      repo: 'acme/lib-core',
      package: 'lib-core',
      version: '2.4.0',
    });
    accepts([], { kind: 'record', event: observed }, [observed]);
  });

  it('refuses an event the lane does not allow', () => {
    refuses(
      lanes.stuck,
      { kind: 'record', event: started('plan', 1) },
      /batch b1 is stuck; step.started needs it brewing/,
    );
  });

  it('refuses an event the fold would throw on', () => {
    const decomposed: RecordedEvent = eventBuilders['order.decomposed']({
      batchId: 'b1',
      subOrders: [{ issue: 101, repo: 'acme/api' }],
      dependencies: [],
    });
    refuses([], { kind: 'record', event: decomposed }, /batch b1 was never ordered/);
  });
});

describe('decide order and unrouted: a routing deadline (ADR 0032)', () => {
  const late = eventBuilders['batch.ordered']({
    batchId: 'b1',
    order: { issue: 100 },
    routeBy: '2026-10-15T11:00:00.000Z',
  });
  const routing: StuckReason = { kind: 'routing', deadlineAt: '2026-10-15T11:00:00.000Z' };
  const unroutable = ['retry', 'recipe', 'cancel'] as const;
  const stuckOnRouting = [late, stuckOn(routing, unroutable)];

  it('orders a batch, to be routed within the routing interval, and records when (ADR 0179)', () => {
    accepts([], { kind: 'order', batchId: 'b1', order: { issue: 100 } }, [
      eventBuilders['batch.ordered']({
        batchId: 'b1',
        order: { issue: 100 },
        routeBy: inAnHour,
        at: atNow,
      }),
    ]);
  });

  it('orders the batch of a sub-order with its parent batch', () => {
    accepts(
      [ordered],
      { kind: 'order', batchId: 'b2', order: { issue: 101 }, parentBatchId: 'b1' },
      [
        eventBuilders['batch.ordered']({
          batchId: 'b2',
          order: { issue: 101 },
          parentBatchId: 'b1',
          routeBy: inAnHour,
          at: atNow,
        }),
      ],
    );
  });

  it('refuses a batch ordered twice', () => {
    refuses([ordered], { kind: 'order', batchId: 'b1', order: { issue: 100 } }, /already ordered/);
  });

  it('offers retry, recipe and cancel for a batch Stuck on routing', () => {
    assert.deepStrictEqual(stuckOptions(routing), [...unroutable]);
  });

  it('makes an Ordered batch past its routing deadline Stuck on routing', () => {
    accepts([late], { kind: 'unrouted', batchId: 'b1' }, [stuckOn(routing, unroutable)]);
  });

  it('refuses an Ordered batch whose routing deadline is ahead', () => {
    refuses(
      [ordered],
      { kind: 'unrouted', batchId: 'b1' },
      /batch b1 is not due to be routed until 2026-12-31T00:00:00.000Z/,
    );
  });

  for (const [lane, events] of otherLanes('ordered')) {
    it(`refuses unrouted when the batch is ${lane}`, () => {
      refuses(events, { kind: 'unrouted', batchId: 'b1' }, /unrouted needs it ordered/);
    });
  }

  it('sends a batch Stuck on routing back to Ordered on retry, with a new routing deadline', () => {
    const retry: Command = { kind: 'retry', batchId: 'b1', ...by };
    accepts(stuckOnRouting, retry, [
      eventBuilders['batch.resumed']({ batchId: 'b1', ...by, action: 'retry', routeBy: inAnHour }),
    ]);
  });

  it('brews a batch Stuck on routing once a human chooses its recipe', () => {
    const recipe: Command = { kind: 'recipe', batchId: 'b1', ...by, recipe: 'pint', reason: 'r' };
    accepts(stuckOnRouting, recipe, [
      recipeChosenBy.human({
        batchId: 'b1',
        recipe: 'pint',
        recipeType: 'brew',
        reason: 'r',
        ...by,
      }),
      resumed('recipe'),
      next('plan'),
    ]);
  });

  it('refuses to skip for a batch Stuck on routing: it has no step', () => {
    const skip: Command = { kind: 'skip', batchId: 'b1', ...by };
    refuses(stuckOnRouting, skip, /batch b1 does not offer skip/);
    refuses([late, stuckOn(routing, ['skip', 'cancel'])], skip, /batch b1 has no step to skip/);
  });
});

describe('decide route: ordered or conditioning → brewing', () => {
  const route: Command = {
    kind: 'route',
    batchId: 'b1',
    recipe: 'pint',
    reason: 'small',
    source: 'router',
  };
  const routed: Event[] = [
    recipeChosenBy.router({
      batchId: 'b1',
      recipe: 'pint',
      recipeType: 'brew',
      reason: 'small',
    }),
    next('plan'),
  ];

  it('chooses the recipe and schedules its first step', () => {
    accepts(lanes.ordered, route, routed);
  });

  it('ends Conditioning', () => {
    accepts(lanes.conditioning, route, routed);
  });

  it('records the type of the recipe it chooses, mash for one that plans (ADR 0365): regression test', () => {
    accepts(lanes.ordered, { ...route, recipe: 'wort' }, [
      recipeChosenBy.router({
        batchId: 'b1',
        recipe: 'wort',
        recipeType: 'mash',
        reason: 'small',
      }),
      next('plan'),
    ]);
  });

  it('refuses a recipe the Brewery does not have', () => {
    refuses(lanes.ordered, { ...route, recipe: 'stout' }, /the Brewery has no recipe stout/);
  });

  for (const [lane, events] of otherLanes('ordered', 'conditioning')) {
    it(`refuses a batch that is ${lane}`, () => {
      refuses(
        events,
        route,
        new RegExp(`batch b1 is ${lane}; route needs it ordered or conditioning`),
      );
    });
  }
});

describe('decide finish', () => {
  const finish = (
    ending: Extract<Command, { kind: 'finish' }>['ending'],
    stepId = 'plan',
    attempt = 1,
  ): Command => ({
    kind: 'finish',
    batchId: 'b1',
    stepId,
    attempt,
    ending,
  });
  const finished = (
    outcome: StepOutcome,
    stepId = 'plan',
    attempt = 1,
    recorded: Partial<Omit<Extract<Event, { type: 'step.finished' }>, 'type'>> = {},
  ) =>
    eventBuilders['step.finished']({
      batchId: 'b1',
      stepId,
      attempt,
      at: atNow,
      outcome,
      ...recorded,
    });
  const succeeded = { kind: 'succeeded', output: { plan: 'ok' } } as const;
  const retryable = { kind: 'failed', retryable: true, reason: 'out doc missing' } as const;
  const final = { kind: 'failed', retryable: false, reason: 'tests fail' } as const;

  it('schedules the next step when a step succeeded', () => {
    accepts(brewing(), finish(succeeded), [finished(succeeded), next('implement')]);
  });

  it('records the tip of the branch the attempt committed on, for its step commits to end at (ADR 0478)', () => {
    const tip = 'd'.repeat(40);
    const decision = decide(fold(brewing()), { ...finish(succeeded), tip } as Command, context);
    assert.deepStrictEqual(
      decision.kind === 'accepted' && decision.events[0],
      finished(succeeded, 'plan', 1, { tip }),
    );
  });

  it('records the usage of the attempt', () => {
    const usage = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 1 };
    const decision = decide(fold(brewing()), { ...finish(succeeded), usage } as Command, context);
    assert.deepStrictEqual(
      decision.kind === 'accepted' && decision.events[0],
      finished(succeeded, 'plan', 1, { usage }),
    );
  });

  // The event says when the engine decided the attempt ended, by the clock it was given: an
  // attempt a Stuck stops never finishes, so the Stuck says when it came.
  it('records when the batch went Stuck, by the time the engine decided it', () => {
    const later = new Date('2026-10-15T12:34:56.000Z');
    const failed = { kind: 'failed', retryable: false, reason: 'boom' } as const;
    const decision = decide(fold(brewing()), finish(failed), { ...context, now: later });
    const stuckEvent = decision.kind === 'accepted' ? decision.events.at(-1) : undefined;
    assert.equal(stuckEvent?.type, 'batch.stuck');
    assert.equal(stuckEvent?.type === 'batch.stuck' && stuckEvent.at, '2026-10-15T12:34:56.000Z');
  });

  it('records when the attempt ended, by the time the engine decided it', () => {
    const later = new Date('2026-10-15T12:34:56.000Z');
    const decision = decide(fold(brewing()), finish(succeeded), { ...context, now: later });
    const [event] = decision.kind === 'accepted' ? decision.events : [];
    assert.equal(event?.type, 'step.finished');
    assert.equal(event?.type === 'step.finished' && event.at, '2026-10-15T12:34:56.000Z');
  });

  it('records the gravity readings of a check attempt (ADR 0069)', () => {
    const readings = [
      { result: 'skipped', check: 'lint' },
      {
        result: 'exited',
        durationMs: 0,
        check: 'test',
        command: 'npm test',
        exitCode: 1,
        tail: 'not ok 1',
      },
    ] as const;
    const decision = decide(fold(brewing()), { ...finish(final), readings } as Command, context);
    assert.deepStrictEqual(
      decision.kind === 'accepted' && decision.events[0],
      finished(final, 'plan', 1, { readings: [...readings] }),
    );
  });

  it("records what a check step's uncovered-line check did not measure (ADR 0274): regression test", () => {
    const coverage = { notLoaded: { files: ['src/types.ts'], more: 0 }, unmeasured: ['legacy'] };
    const decision = decide(fold(brewing()), { ...finish(final), coverage } as Command, context);
    assert.deepStrictEqual(
      decision.kind === 'accepted' && decision.events[0],
      finished(final, 'plan', 1, { coverage }),
    );
  });

  it("records the baseline runs of a Brett attempt beside its mutants, for the engine's time (#1816)", () => {
    const mutants = [
      {
        file: 'src/add.mjs',
        line: 1,
        description: 'add subtracts',
        verdict: { kind: 'survived' },
        durationMs: 20_000,
      },
    ] as const;
    const baselines = [baselineRecord(60_000), baselineRecord(30_000)];
    const command = { ...finish(succeeded), mutants } as Command;
    const decision = decide(fold(brewing()), withBaselines(command, baselines), context);
    assert.deepStrictEqual(
      decision.kind === 'accepted' && decision.events[0],
      finished(succeeded, 'plan', 1, withBaselines({ mutants: [...mutants] }, baselines)),
    );
  });

  it('records the house-yeast rules the attempt was given (ADR 0169)', () => {
    const houseYeast = { selected: ['cents'], cut: [], invalid: ['house-yeast/x.md'] };
    const decision = decide(fold(brewing()), { ...finish(final), houseYeast } as Command, context);
    assert.deepStrictEqual(
      decision.kind === 'accepted' && decision.events[0],
      finished(final, 'plan', 1, { houseYeast }),
    );
  });

  it('records the comments the attempt was told (ADR 0338)', () => {
    const commentsHeard = [{ repo: 'acme/brewery', issue: 12, id: 502 }];
    const decision = decide(
      fold(brewing()),
      { ...finish(final), commentsHeard } as Command,
      context,
    );
    assert.deepStrictEqual(
      decision.kind === 'accepted' && decision.events[0],
      finished(final, 'plan', 1, { commentsHeard }),
    );
  });

  describe('the digests the attempt read (ADR 1192a)', () => {
    const read = {
      brewer: 'b'.repeat(64),
      inputs: [{ name: 'order', digest: 'c'.repeat(64) }],
      comments: [{ repo: 'acme/brewery', issue: 12, id: 502, digest: 'd'.repeat(64) }],
      rules: [{ id: 'waits', digest: 'e'.repeat(64) }],
    };
    const recorded = (stepId = 'plan', attempt = 1) =>
      attemptReadEvent({ batchId: 'b1', stepId, attempt, at: atNow, ...read });
    /** The command that ends `stepId`'s attempt with `ending`, the digests the runner's end held beside it. */
    const finishWithRead = (
      ending: Extract<Command, { kind: 'finish' }>['ending'],
      stepId = 'plan',
      attempt = 1,
    ): Command => {
      const digests: object = { read };
      return { ...finish(ending, stepId, attempt), ...digests } as Command;
    };

    it('records them as attempt.read, right before the step.finished it ends with', () => {
      accepts(brewing(), finishWithRead(succeeded), [
        recorded(),
        finished(succeeded),
        next('implement'),
      ]);
    });

    it('records them whatever the ending, a failure that retries too', () => {
      accepts(brewing(), finishWithRead(retryable), [
        recorded(),
        finished(retryable),
        retried('plan', 2),
      ]);
    });

    it('records them for the attempt that ended, by its step and its number', () => {
      accepts(brewing('plan', 2), finishWithRead(succeeded, 'plan', 2), [
        recorded('plan', 2),
        finished(succeeded, 'plan', 2),
        next('implement'),
      ]);
    });

    it('records them by the time the engine decided the attempt ended', () => {
      const later = new Date('2026-10-15T12:34:56.000Z');
      const decision = decide(fold(brewing()), finishWithRead(succeeded), {
        ...context,
        now: later,
      });
      const [event] = decision.kind === 'accepted' ? decision.events : [];
      assert.deepStrictEqual(event, { ...recorded(), at: later.toISOString() });
    });
  });

  it('puts the batch on tap when the last step succeeded', () => {
    accepts(brewing('patch', 1, 'nip'), finish(succeeded, 'patch'), [
      finished(succeeded, 'patch'),
      onTapWith([pullRequest]),
    ]);
  });

  it('retries a retryable failure while the step has attempts left', () => {
    accepts(brewing(), finish(retryable), [finished(retryable), retried('plan', 2)]);
  });

  it('makes the batch Stuck when a retryable failure has no attempts left', () => {
    accepts(brewing('plan', 2), finish(retryable, 'plan', 2), [
      finished(retryable, 'plan', 2),
      stuckOn({
        kind: 'attempts_exhausted',
        stepId: 'plan',
        attempts: 2,
        lastReason: 'out doc missing',
      }),
    ]);
  });

  it('sends a failed check back along its route, recording the route on the schedule', () => {
    accepts(brewing('green'), finish(final, 'green'), [
      finished(final, 'green'),
      next('implement', 1, { route: { from: 'green', why: 'failed' } }),
    ]);
  });

  it('retries a retryable failure of a step with a route while it has attempts left', () => {
    accepts(brewing('green'), finish(retryable, 'green'), [
      finished(retryable, 'green'),
      retried('green', 2),
    ]);
  });

  it('sends a retryable failure back along its route once the attempts are used up', () => {
    accepts(brewing('green', 3), finish(retryable, 'green', 3), [
      finished(retryable, 'green', 3),
      next('implement', 1, { route: { from: 'green', why: 'failed' } }),
    ]);
  });

  it('never sends a cancelled attempt along a route', () => {
    const cancel = { kind: 'cancelled' } as const;
    accepts(brewing('green', 3), finish(cancel, 'green', 3), [
      finished(cancel, 'green', 3),
      stuckOn({
        kind: 'attempts_exhausted',
        stepId: 'green',
        attempts: 3,
        lastReason: 'the attempt was cancelled',
      }),
    ]);
  });

  it('makes the batch Stuck when a final failure has no route', () => {
    accepts(brewing(), finish(final), [
      finished(final),
      stuckOn({
        kind: 'attempts_exhausted',
        stepId: 'plan',
        attempts: 1,
        lastReason: 'tests fail',
      }),
    ]);
  });

  it('makes the batch Stuck with the questions of needs_input', () => {
    const needs: StepOutcome = { kind: 'needs_input', questions: [question] };
    accepts(brewing(), finish(needs), [finished(needs), stuckOn(needsInput)]);
  });

  it('retries a cancelled attempt while the step has attempts left', () => {
    const cancel = { kind: 'cancelled' } as const;
    accepts(brewing(), finish(cancel), [finished(cancel), retried('plan', 2)]);
  });

  it('makes the batch Stuck when a cancelled attempt has no attempts left', () => {
    const cancel = { kind: 'cancelled' } as const;
    accepts(brewing('plan', 2), finish(cancel, 'plan', 2), [
      finished(cancel, 'plan', 2),
      stuckOn({
        kind: 'attempts_exhausted',
        stepId: 'plan',
        attempts: 2,
        lastReason: 'the attempt was cancelled',
      }),
    ]);
  });

  describe('a blocked out doc', () => {
    const blocked = (blockerKind: 'findings' | 'environment' | 'divergence') =>
      ({ kind: 'blocked', blockerKind, summary: 'the test is wrong' }) as const;
    const recorded = (blockerKind: string) =>
      ({
        kind: 'failed',
        retryable: false,
        reason: `blocked (${blockerKind}): the test is wrong`,
      }) as const;

    it('is recorded as a final failure, and findings go back along the route', () => {
      accepts(brewing('implement'), finish(blocked('findings'), 'implement'), [
        finished(recorded('findings'), 'implement'),
        next('plan', 1, { route: { from: 'implement', why: 'findings' } }),
      ]);
    });

    it('with findings and no route makes the batch Stuck, as it did before ADR 0192', () => {
      const withFindings = {
        ...blocked('findings'),
        findings: [{ severity: 'major', why: 'no deadline', introduced: true, confidence: 0.9 }],
      } as const;
      accepts(brewing(), finish(withFindings), [
        finished(recorded('findings'), 'plan', 1, {
          findings: { kept: withFindings.findings.map(stored), more: 0 },
        }),
        stuckOn({
          kind: 'blocked',
          stepId: 'plan',
          blockerKind: 'findings',
          summary: 'the test is wrong',
        }),
      ]);
    });

    for (const blockerKind of ['environment', 'divergence'] as const) {
      it(`with ${blockerKind} makes the batch Stuck at once, even with a route`, () => {
        accepts(brewing('implement'), finish(blocked(blockerKind), 'implement'), [
          finished(recorded(blockerKind), 'implement'),
          stuckOn({
            kind: 'blocked',
            stepId: 'implement',
            blockerKind,
            summary: 'the test is wrong',
          }),
        ]);
      });
    }
  });

  it('refuses an attempt that is not the latest of its step', () => {
    const retried = [...brewing(), failed('plan', 1), next('plan', 2)];
    refuses(
      retried,
      finish(succeeded),
      /attempt plan#1 of batch b1 is not the latest attempt of its step/,
    );
  });

  it('refuses a batch without a recipe', () => {
    refuses(
      [ordered, scheduled('plan'), started('plan')],
      finish(succeeded),
      /batch b1 has no recipe/,
    );
  });

  it('refuses a recipe the Brewery no longer has', () => {
    refuses(brewing('plan', 1, 'stout'), finish(succeeded), /the Brewery has no recipe stout/);
  });

  for (const [lane, events] of otherLanes('brewing')) {
    it(`refuses a batch that is ${lane}`, () => {
      refuses(
        events,
        finish(succeeded),
        new RegExp(`batch b1 is ${lane}; finish needs it brewing`),
      );
    });
  }
});

describe('decide expire: brewing → Stuck (invariant I5)', () => {
  const expire: Command = { kind: 'expire', batchId: 'b1', stepId: 'plan', attempt: 1 };

  it('makes the batch Stuck when the attempt is past its deadline', () => {
    accepts(brewing(), expire, [
      stuckOn({ kind: 'deadline_passed', stepId: 'plan', deadlineAt: '2026-10-15T11:00:00.000Z' }),
    ]);
  });

  it('makes the batch Stuck when the deadline is now, as the store counts it due', () => {
    const atNow = now.toISOString();
    accepts([ordered, chosen(), scheduled('plan', 1, atNow), started('plan')], expire, [
      stuckOn({ kind: 'deadline_passed', stepId: 'plan', deadlineAt: atNow }),
    ]);
  });

  it('refuses an attempt whose deadline is still ahead', () => {
    const events = [ordered, chosen(), scheduled('plan', 1, inAnHour), started('plan')];
    refuses(events, expire, /attempt plan#1 of batch b1 is not due until 2026-10-15T13:00:00.000Z/);
  });

  it('refuses an attempt that finished', () => {
    refuses(
      [...brewing(), failed('plan', 1), scheduled('plan', 2)],
      expire,
      /attempt plan#1 of batch b1 is not running/,
    );
  });

  it('refuses the latest attempt of a step once it finished', () => {
    const succeeded = finishedAtNoon('plan', 1, { kind: 'succeeded', output: null });
    refuses(
      [...brewing(), succeeded, next('implement')],
      expire,
      /attempt plan#1 of batch b1 is not running/,
    );
  });

  it('refuses an attempt a later attempt of its step replaced', () => {
    refuses(
      [ordered, chosen(), scheduled('plan', 1), scheduled('plan', 2)],
      expire,
      /attempt plan#1 of batch b1 is not running/,
    );
  });

  it('refuses an attempt that was never scheduled', () => {
    refuses(brewing(), { ...expire, attempt: 3 }, /attempt plan#3 of batch b1 is not running/);
  });

  it('refuses, after a skip, the attempt that expired, and its late finish (ADR 0025)', () => {
    let state = fold(brewing());
    for (const command of [expire, { kind: 'skip', batchId: 'b1', ...by }] as Command[]) {
      const decision = decide(state, command, context);
      assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
      if (decision.kind === 'accepted') state = fold(decision.events, state);
    }
    refuses(state, expire, /attempt plan#1 of batch b1 is not running/);
    const late: Command = {
      kind: 'finish',
      batchId: 'b1',
      stepId: 'plan',
      attempt: 1,
      ending: { kind: 'succeeded', output: null },
    };
    refuses(state, late, /attempt plan#1 of batch b1 was abandoned when the batch got stuck/);
  });

  for (const [lane, events] of otherLanes('brewing')) {
    it(`refuses a batch that is ${lane}`, () => {
      refuses(events, expire, new RegExp(`batch b1 is ${lane}; expire needs it brewing`));
    });
  }
});

describe('decide lose: a lost attempt is retried (ADR 0027)', () => {
  // A lease that ran out with its owner gone: the driver that ran the attempt stopped.
  const stopped = 'the lease of runner-1 expired at 2026-10-15T11:59:00.000Z';
  // A loss that is no driver's stop: the supervisor records no other reason today, but a `lose`
  // command may carry any (a crash of the attempt itself, a lost worktree).
  const gone = 'the worktree of the attempt is gone';
  const lose = (stepId = 'plan', attempt = 1, reason = stopped): Command => ({
    kind: 'lose',
    batchId: 'b1',
    stepId,
    attempt,
    reason,
  });
  const lastReason = (reason = stopped) => `the attempt was lost: ${reason}`;
  const lost = (stepId = 'plan', attempt = 1, reason = stopped) =>
    finishedAtNoon(stepId, attempt, {
      kind: 'failed',
      retryable: true,
      reason: lastReason(reason),
    });
  /** Batch b1 with `stepId`'s earlier attempts lost for `reasons`, and the next one running. */
  const afterLosses = (stepId: string, reasons: readonly string[]): Event[] => [
    ordered,
    chosen(),
    ...reasons.flatMap((reason, i) => [
      scheduled(stepId, i + 1),
      started(stepId, i + 1),
      lost(stepId, i + 1, reason),
    ]),
    scheduled(stepId, reasons.length + 1),
    started(stepId, reasons.length + 1),
  ];

  it('records the attempt as a retryable failure and schedules the next attempt', () => {
    accepts(brewing(), lose(), [lost(), retried('plan', 2)]);
  });

  for (const owner of ['runner-1', 'cellar']) {
    it(`schedules the attempt again when the driver ${owner} stopped, though the step has no attempts left (#1372)`, () => {
      const reason = `the lease of ${owner} expired at 2026-10-15T11:59:00.000Z`;
      accepts(brewing('plan', 2), lose('plan', 2, reason), [
        lost('plan', 2, reason),
        retried('plan', 3),
      ]);
    });
  }

  it('schedules a check step again after a second loss to a stopped driver in a row (#1372)', () => {
    const events = afterLosses('green', [stopped]);
    accepts(events, lose('green', 2), [lost('green', 2), retried('green', 3)]);
  });

  it('makes the batch Stuck on a check step a stopped driver keeps losing, four times in a row (#1754)', () => {
    // Green has three attempts. The first two losses count against none, the third and fourth
    // count two, so the history stands; the fifth is the third counted and leaves none.
    const events = afterLosses('green', [stopped, stopped, stopped, stopped]);
    const decision = decide(fold(events), lose('green', 5), context);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    const recorded = decision.kind === 'accepted' ? decision.events : [];
    assert.deepStrictEqual(recorded[0], lost('green', 5));
    assert.deepStrictEqual(
      recorded.map(({ type }) => type),
      ['step.finished', 'batch.stuck'],
    );
    const stuck = recorded[1];
    assert.ok(stuck?.type === 'batch.stuck');
    assert.equal(stuck.reason.kind, 'attempts_exhausted');
    assert.equal(stuck.reason.kind === 'attempts_exhausted' && stuck.reason.stepId, 'green');
  });

  it('counts none of the attempts a stopped driver lost against a failure that comes after (#1372)', () => {
    accepts(afterLosses('plan', [stopped]), lose('plan', 2, gone), [
      lost('plan', 2, gone),
      retried('plan', 3),
    ]);
  });

  it('still counts the attempts that failed for another reason, beside those a stopped driver lost (#1372)', () => {
    // plan#1 failed (counts), plan#2 was cut off (does not), plan#3 failed (counts): none is left.
    const events = [
      ...brewing('plan', 2),
      lost('plan', 2),
      scheduled('plan', 3),
      started('plan', 3),
    ];
    accepts(events, lose('plan', 3, gone), [
      lost('plan', 3, gone),
      stuckOn({
        kind: 'attempts_exhausted',
        stepId: 'plan',
        attempts: 2,
        lastReason: lastReason(gone),
      }),
    ]);
  });

  it('makes the batch Stuck when the step has no attempts left for a loss that is no driver stop (regression test)', () => {
    accepts(brewing('plan', 2), lose('plan', 2, gone), [
      lost('plan', 2, gone),
      stuckOn({
        kind: 'attempts_exhausted',
        stepId: 'plan',
        attempts: 2,
        lastReason: lastReason(gone),
      }),
    ]);
  });

  it('counts a lease that ran out in words the supervisor does not record (regression test)', () => {
    const reason = 'the lease of runner-1 expired at yesterday';
    accepts(brewing('plan', 2), lose('plan', 2, reason), [
      lost('plan', 2, reason),
      stuckOn({
        kind: 'attempts_exhausted',
        stepId: 'plan',
        attempts: 2,
        lastReason: lastReason(reason),
      }),
    ]);
  });

  it('never sends a lost attempt along a route, a stopped driver’s too', () => {
    accepts(brewing('green', 3), lose('green', 3), [lost('green', 3), retried('green', 4)]);
  });

  it('never sends a lost attempt along a route when no attempt is left (regression test)', () => {
    accepts(brewing('green', 3), lose('green', 3, gone), [
      lost('green', 3, gone),
      stuckOn({
        kind: 'attempts_exhausted',
        stepId: 'green',
        attempts: 3,
        lastReason: lastReason(gone),
      }),
    ]);
  });

  it('refuses an attempt that has not started', () => {
    refuses(
      [ordered, chosen(), scheduled('plan')],
      lose(),
      /attempt plan#1 of batch b1 has not started/,
    );
  });

  it('refuses an attempt that finished', () => {
    refuses(
      [...brewing(), failed('plan', 1), scheduled('plan', 2)],
      lose(),
      /attempt plan#1 of batch b1 is not running/,
    );
  });

  it('refuses an attempt that was never scheduled', () => {
    refuses(brewing(), lose('plan', 3), /attempt plan#3 of batch b1 is not running/);
  });

  for (const [lane, events] of otherLanes('brewing')) {
    it(`refuses a batch that is ${lane}`, () => {
      refuses(events, lose(), new RegExp(`batch b1 is ${lane}; lose needs it brewing`));
    });
  }
});

describe('decide stall: brewing → Stuck (ADR 0027)', () => {
  const stall: Command = {
    kind: 'stall',
    batchId: 'b1',
    stepId: 'plan',
    attempt: 1,
    lastProgressAt: new Date('2026-10-15T11:40:00.000Z'),
    turnsWithoutProgress: 60,
  };

  it('makes the batch Stuck, saying when the attempt last made progress', () => {
    accepts(brewing(), stall, [
      stuckOn({
        kind: 'stalled',
        stepId: 'plan',
        lastProgressAt: '2026-10-15T11:40:00.000Z',
        turnsWithoutProgress: 60,
      }),
    ]);
  });

  it('refuses an attempt that has not started', () => {
    refuses(
      [ordered, chosen(), scheduled('plan')],
      stall,
      /attempt plan#1 of batch b1 has not started/,
    );
  });

  it('refuses an attempt that finished', () => {
    refuses(
      [...brewing(), failed('plan', 1), scheduled('plan', 2)],
      stall,
      /attempt plan#1 of batch b1 is not running/,
    );
  });

  for (const [lane, events] of otherLanes('brewing')) {
    it(`refuses a batch that is ${lane}`, () => {
      refuses(events, stall, new RegExp(`batch b1 is ${lane}; stall needs it brewing`));
    });
  }
});

describe('decide wait: ordered → Conditioning', () => {
  const wait = (on: WaitCondition): Command => ({ kind: 'wait', batchId: 'b1', on });
  const waiting = (on: WaitCondition) =>
    eventBuilders['batch.waiting']({ batchId: 'b1', on, remindAt: inTwoDays });
  const release: WaitCondition = {
    kind: 'release',
    repo: 'acme/lib-core',
    package: 'lib-core',
    minVersion: '2.4.0',
  };

  it('waits with a reminder', () => {
    accepts(lanes.ordered, wait(release), [waiting(release)]);
  });

  it('waits for something else while Conditioning', () => {
    accepts(lanes.conditioning, wait(release), [waiting(release)]);
  });

  it('waits for a sibling batch', () => {
    const sibling: WaitCondition = { kind: 'sibling', batchId: 'b2' };
    accepts(
      [
        ordered,
        eventBuilders['batch.ordered']({
          batchId: 'b2',
          order: { issue: 200 },
          routeBy: '2026-12-31T00:00:00.000Z',
        }),
      ],
      wait(sibling),
      [waiting(sibling)],
    );
  });

  it('refuses a sibling batch that was never ordered', () => {
    refuses(
      lanes.ordered,
      wait({ kind: 'sibling', batchId: 'b2' }),
      /sibling batch b2 was never ordered/,
    );
  });

  it('refuses to wait for itself', () => {
    refuses(
      lanes.ordered,
      wait({ kind: 'sibling', batchId: 'b1' }),
      /batch b1 cannot wait for itself/,
    );
  });

  for (const [lane, events] of otherLanes('ordered', 'conditioning')) {
    it(`refuses a batch that is ${lane}`, () => {
      refuses(
        events,
        wait(release),
        new RegExp(`batch b1 is ${lane}; wait needs it ordered or conditioning`),
      );
    });
  }
});

describe('decide remind (ADR 0025)', () => {
  const remind: Command = { kind: 'remind', batchId: 'b1' };

  it('sets the next reminder of a Conditioning batch', () => {
    accepts(lanes.conditioning, remind, [
      eventBuilders['batch.waiting']({ batchId: 'b1', on: merge, remindAt: inTwoDays }),
    ]);
  });

  it('sets the next reminder of a Stuck batch, keeping its reason and options', () => {
    const events = [
      ...brewing(),
      // Made Stuck earlier than now: the reminder records its own time.
      eventBuilders['batch.stuck']({
        at: '2026-10-15T10:00:00.000Z',
        batchId: 'b1',
        reason: needsInput,
        options: ['answer', 'cancel'],
        remindAt: '2026-10-15T11:00:00.000Z',
      }),
    ];
    accepts(events, remind, [stuckOn(needsInput, ['answer', 'cancel'])]);
  });

  it('sets the next reminder when the current one is due now', () => {
    const waiting = eventBuilders['batch.waiting']({
      batchId: 'b1',
      on: merge,
      remindAt: now.toISOString(),
    });
    accepts([ordered, waiting], remind, [
      eventBuilders['batch.waiting']({ batchId: 'b1', on: merge, remindAt: inTwoDays }),
    ]);
  });

  it('refuses a Conditioning reminder that is not due', () => {
    const waiting = eventBuilders['batch.waiting']({
      batchId: 'b1',
      on: merge,
      remindAt: inAnHour,
    });
    refuses(
      [ordered, waiting],
      remind,
      /the reminder of batch b1 is not due until 2026-10-15T13:00:00.000Z/,
    );
  });

  it('refuses a reminder that is not due', () => {
    refuses(
      lanes.stuck,
      remind,
      /the reminder of batch b1 is not due until 2026-10-16T12:00:00.000Z/,
    );
  });

  for (const [lane, events] of otherLanes('conditioning', 'stuck')) {
    it(`refuses a batch that is ${lane}`, () => {
      refuses(
        events,
        remind,
        new RegExp(`batch b1 is ${lane}; remind needs it conditioning or stuck`),
      );
    });
  }
});

describe('decide retry: Stuck → brewing', () => {
  const retry: Command = { kind: 'retry', batchId: 'b1', ...by };

  it('schedules the next attempt of the step that made the batch Stuck, as a retry (ADR 0117)', () => {
    accepts(lanes.stuck, retry, [resumed('retry'), retried('plan', 2)]);
  });

  it('refuses when the Stuck batch does not offer it', () => {
    refuses(stuck(needsInput, ['answer', 'cancel']), retry, /batch b1 does not offer retry/);
  });

  for (const [lane, events] of otherLanes('stuck')) {
    it(`refuses a batch that is ${lane}`, () => {
      refuses(events, retry, new RegExp(`batch b1 is ${lane}; retry needs it stuck`));
    });
  }
});

describe('decide skip: Stuck → brewing or on tap', () => {
  const skip: Command = { kind: 'skip', batchId: 'b1', ...by };

  it('schedules the step after the one that made the batch Stuck', () => {
    accepts(lanes.stuck, skip, [resumed('skip'), next('implement')]);
  });

  it('puts the batch on tap when it skips the last step', () => {
    const events = [...brewing('patch', 1, 'nip'), stuckEvent({ ...needsInput, stepId: 'patch' })];
    accepts(events, skip, [resumed('skip'), onTapWith([pullRequest])]);
  });

  it('refuses when the Stuck batch does not offer it', () => {
    refuses(stuck(needsInput, ['answer', 'cancel']), skip, /batch b1 does not offer skip/);
  });

  for (const [lane, events] of otherLanes('stuck')) {
    it(`refuses a batch that is ${lane}`, () => {
      refuses(events, skip, new RegExp(`batch b1 is ${lane}; skip needs it stuck`));
    });
  }
});

describe('decide retry and answer: the step a human names, never skipped (ADR 0064)', () => {
  // The same recipe, but one whose plan step would be skipped if the batch reached it.
  const skipping: Context = {
    ...context,
    recipes: fakeRecipes({
      pint: fakeRecipe({
        steps: ['plan', 'implement', 'green'],
        skips: { plan: 'recipe.testFirst' },
      }),
    }),
  };
  const answers = [{ q: question.q, answer: 'keep' }];
  for (const command of [
    { kind: 'retry', batchId: 'b1', ...by },
    { kind: 'answer', batchId: 'b1', answers, ...by },
  ] as const satisfies readonly Command[]) {
    it(`schedules the step on ${command.kind}, without asking its when`, () => {
      const decision = decide(fold(stuck()), command, skipping);
      assert.deepStrictEqual(decision, decide(fold(stuck()), command, context));
      assert.ok(decision.kind === 'accepted');
      // An answer is no retry: its attempt is marked answered, and gets the answers.
      const expected =
        command.kind === 'retry' ? retried('plan', 2) : next('plan', 2, { answered: true });
      assert.deepStrictEqual(decision.events.at(-1), expected);
    });
  }

  it('makes the batch Stuck on a divergence when a failed check routes back to a skipped step', () => {
    const skippedImplement: Event[] = [
      ordered,
      chosen(),
      scheduled('plan'),
      started('plan'),
      finishedAtNoon('plan', 1, { kind: 'succeeded', output: null }),
      eventBuilders['step.skipped']({
        batchId: 'b1',
        stepId: 'implement',
        when: 'recipe.testFirst',
      }),
      scheduled('green'),
      started('green'),
    ];
    const outcome = { kind: 'failed', retryable: false, reason: 'tests fail' } as const;
    const finish: Command = {
      kind: 'finish',
      batchId: 'b1',
      stepId: 'green',
      attempt: 1,
      ending: outcome,
    };
    assert.deepStrictEqual(decide(fold(skippedImplement), finish, context), {
      kind: 'accepted',
      events: [
        eventBuilders['step.finished']({
          batchId: 'b1',
          stepId: 'green',
          attempt: 1,
          at: atNow,
          outcome,
        }),
        stuckOn({
          kind: 'blocked',
          stepId: 'green',
          blockerKind: 'divergence',
          summary: 'step green routes back to step implement, which was skipped',
        }),
      ],
    });
  });

  describe("a check step's conflict at its base merge (#1261, ADR 0461)", () => {
    const tip = 'e'.repeat(40);
    const summary = 'conflicts with main in src/a.ts, logo.png';
    const ran: Event[] = [
      ordered,
      chosen(),
      scheduled('plan'),
      started('plan'),
      finishedAtNoon('plan', 1, { kind: 'succeeded', output: null }),
    ];
    const conflict: Command = {
      kind: 'finish',
      batchId: 'b1',
      stepId: 'green',
      attempt: 1,
      ending: { kind: 'blocked', blockerKind: 'divergence', summary, conflict: { tip } },
    };

    it('is Stuck naming the conflicting files when the step it routes back to was skipped', () => {
      const skipped = eventBuilders['step.skipped']({
        batchId: 'b1',
        stepId: 'implement',
        when: 'recipe.testFirst',
      });
      const decision = decide(
        fold([...ran, skipped, scheduled('green'), started('green')]),
        conflict,
        context,
      );
      assert.ok(decision.kind === 'accepted');
      assert.deepStrictEqual(
        decision.events.at(-1),
        stuckOn({ kind: 'blocked', stepId: 'green', blockerKind: 'divergence', summary }),
      );
    });

    it('goes back to the step along its onFail route, with the conflict and its tip, when it ran: regression test', () => {
      const decision = decide(
        fold([...ran, scheduled('green'), started('green')]),
        conflict,
        context,
      );
      assert.ok(decision.kind === 'accepted');
      assert.deepStrictEqual(
        decision.events.at(-1),
        next('implement', 1, {
          route: { from: 'green', why: 'failed', cause: { kind: 'conflict', tip } },
        }),
      );
    });
  });

  it('refuses a rewind to a step the batch skipped: it never ran', () => {
    const skipped: Event[] = [
      ordered,
      chosen(),
      eventBuilders['step.skipped']({ batchId: 'b1', stepId: 'gauge', when: 'recipe.testFirst' }),
      scheduled('plan'),
      started('plan'),
      stuckEvent(needsInput),
    ];
    const rewind: Command = {
      kind: 'rewind',
      batchId: 'b1',
      toStepId: 'gauge',
      shas: { 'acme/api': sha },
      ...by,
    };
    const withGauge: Context = {
      ...context,
      recipes: fakeRecipes({ pint: fakeRecipe({ steps: ['gauge', 'plan'] }) }),
    };
    assert.deepStrictEqual(decide(fold(skipped), rewind, withGauge), {
      kind: 'refused',
      reason: 'step gauge of batch b1 was never scheduled',
    });
  });
});

describe('decide answer: Stuck → brewing', () => {
  const answer = (answers: { q: string; answer: string }[]): Command => ({
    kind: 'answer',
    batchId: 'b1',
    ...by,
    answers,
  });
  const keep = [{ q: question.q, answer: 'keep' }];

  it('records the answers and schedules the next attempt of the step that asked, marked answered (ADR 0118)', () => {
    accepts(lanes.stuck, answer(keep), [
      eventBuilders['input.received']({ batchId: 'b1', stepId: 'plan', ...by, answers: keep }),
      resumed('answer'),
      next('plan', 2, { answered: true }),
    ]);
  });

  it('refuses a question left unanswered', () => {
    const two = { ...needsInput, questions: [question, { ...question, q: 'Which version?' }] };
    refuses(stuck(two), answer(keep), /question "Which version\?" has no answer/);
  });

  it('refuses an answer to a question nobody asked', () => {
    refuses(
      lanes.stuck,
      answer([...keep, { q: 'Why?', answer: 'Because' }]),
      /no question "Why\?" was asked/,
    );
  });

  it('refuses two answers to one question', () => {
    refuses(
      lanes.stuck,
      answer([...keep, ...keep]),
      /question "Keep the v1 endpoint\?" has two answers/,
    );
  });

  it('refuses a Stuck batch that is not waiting for answers', () => {
    const exhausted: StuckReason = {
      kind: 'attempts_exhausted',
      stepId: 'plan',
      attempts: 2,
      lastReason: 'x',
    };
    refuses(stuck(exhausted), answer(keep), /batch b1 is not waiting for answers/);
  });

  for (const [lane, events] of otherLanes('stuck')) {
    it(`refuses a batch that is ${lane}`, () => {
      refuses(events, answer(keep), new RegExp(`batch b1 is ${lane}; answer needs it stuck`));
    });
  }
});

describe('decide answer: the answer to a step that chooses the recipe (ADR 0232)', () => {
  const which = {
    q: 'Which recipe brews #100? Suggested: pint: it touches three areas',
    options: ['nip', 'pint'],
    recommended: 'pint',
    whyBlocking: 'The recipe decides what runs next',
  };
  const asking: Event[] = [
    ...brewing('innkeep', 1, 'mash-in'),
    stuckEvent({ kind: 'needs_input', stepId: 'innkeep', questions: [which] }),
  ];
  const answer = (choice: string): Command => ({
    kind: 'answer',
    batchId: 'b1',
    ...by,
    answers: [{ q: which.q, answer: choice }],
  });
  // The choice records the recipe the question suggested, beside the step that asked.
  const chose = (
    recipe: string,
    reason: string,
    suggested = which.recommended,
    recipeType: 'brew' | 'mash' = 'brew',
  ) =>
    recipeChosenBy.human({
      batchId: 'b1',
      recipe,
      recipeType,
      reason,
      ...by,
      askedBy: 'innkeep',
      suggested,
    });
  /** The `input.received` of the answer `choice` to `q`, at innkeep. */
  const received = (q: string, choice: string) =>
    eventBuilders['input.received']({
      batchId: 'b1',
      stepId: 'innkeep',
      ...by,
      answers: [{ q, answer: choice }],
    });

  const answered: [string, string, string][] = [
    ['pint', 'the answer at innkeep: pint, as suggested', 'plan'],
    ['nip', 'the answer at innkeep: nip, not the suggested pint', 'patch'],
  ];
  for (const [choice, reason, first] of answered) {
    it(`chooses ${choice} and starts it from its first step, ${first}`, () => {
      accepts(asking, answer(choice), [
        received(which.q, choice),
        chose(choice, reason),
        resumed('answer'),
        next(first),
      ]);
    });
  }

  it('records the type of the recipe the answer chooses, mash for one that plans (ADR 0365)', () => {
    const plans = { ...which, options: ['nip', 'wort'], recommended: 'wort' };
    const asked: Event[] = [
      ...brewing('innkeep', 1, 'mash-in'),
      stuckEvent({ kind: 'needs_input', stepId: 'innkeep', questions: [plans] }),
    ];
    const command: Command = {
      kind: 'answer',
      batchId: 'b1',
      ...by,
      answers: [{ q: plans.q, answer: 'wort' }],
    };
    accepts(asked, command, [
      received(plans.q, 'wort'),
      chose('wort', 'the answer at innkeep: wort, as suggested', plans.recommended, 'mash'),
      resumed('answer'),
      next('plan'),
    ]);
  });

  it('refuses an answer that is none of the options, naming them, so the batch still asks', () => {
    refuses(asking, answer('stout'), /answer one of the options: nip, pint/);
  });

  it('refuses an option the Brewery no longer has', () => {
    const gone = [
      ...brewing('innkeep', 1, 'mash-in'),
      stuckEvent({
        kind: 'needs_input',
        stepId: 'innkeep',
        questions: [{ ...which, options: ['nip', 'stout'], recommended: 'nip' }],
      }),
    ];
    refuses(gone, answer('stout'), /the Brewery has no recipe stout/);
  });
});

describe('decide recipe: a human chooses the recipe', () => {
  const recipe: Command = {
    kind: 'recipe',
    batchId: 'b1',
    ...by,
    recipe: 'nip',
    reason: 'one file',
  };
  const chosenByHuman = (chosenRecipe = 'nip') =>
    recipeChosenBy.human({
      batchId: 'b1',
      recipe: chosenRecipe,
      recipeType: 'brew',
      reason: 'one file',
      by: 'octocat',
      via: 'comment',
    });

  it('routes an ordered batch', () => {
    accepts(lanes.ordered, recipe, [chosenByHuman(), next('patch')]);
  });

  it('ends Conditioning', () => {
    accepts(lanes.conditioning, recipe, [chosenByHuman(), next('patch')]);
  });

  it('re-routes a Stuck batch from the first step of the new recipe', () => {
    accepts(lanes.stuck, recipe, [chosenByHuman(), resumed('recipe'), next('patch')]);
  });

  it('continues the attempts of a step the new recipe shares', () => {
    accepts(lanes.stuck, { ...recipe, recipe: 'pint' }, [
      chosenByHuman('pint'),
      resumed('recipe'),
      next('plan', 2),
    ]);
  });

  it('refuses a recipe the Brewery does not have', () => {
    refuses(lanes.stuck, { ...recipe, recipe: 'stout' }, /the Brewery has no recipe stout/);
  });

  it('refuses when the Stuck batch does not offer it', () => {
    refuses(stuck(needsInput, ['answer', 'cancel']), recipe, /batch b1 does not offer recipe/);
  });

  for (const [lane, events] of otherLanes('ordered', 'conditioning', 'stuck')) {
    it(`refuses a batch that is ${lane}`, () => {
      refuses(
        events,
        recipe,
        new RegExp(`batch b1 is ${lane}; recipe needs it ordered, conditioning or stuck`),
      );
    });
  }
});

describe('decide rewind: only from Stuck (ADR 0025)', () => {
  const rewind = (
    shas: Record<string, string> = { 'acme/api': sha },
    toStepId = 'plan',
    note?: string,
  ): Command => ({
    kind: 'rewind',
    batchId: 'b1',
    ...by,
    toStepId,
    shas,
    ...(note === undefined ? {} : { note }),
  });

  it('records the commit of each repository and schedules the step it goes back to', () => {
    const events = [
      ...brewing(),
      finishedAtNoon('plan', 1, { kind: 'succeeded', output: null }),
      next('implement'),
      started('implement'),
      stuckEvent({ ...needsInput, stepId: 'implement' }),
    ];
    accepts(events, rewind(), [
      eventBuilders['batch.rewound']({
        batchId: 'b1',
        toStepId: 'plan',
        ...by,
        shas: { 'acme/api': sha },
      }),
      next('plan', 2),
    ]);
  });

  it('refuses a rewind without commits', () => {
    refuses(lanes.stuck, rewind({}), /rewind needs the commit of each repository/);
  });

  it('refuses a step the current recipe does not have', () => {
    const rerouted: Event[] = [
      ...stuck(),
      chosen('nip'),
      resumed('recipe'),
      scheduled('patch'),
      started('patch'),
      stuckEvent({ ...needsInput, stepId: 'patch' }),
    ];
    refuses(rerouted, rewind(), /recipe nip has no step plan/);
  });

  /** The reason a command is refused for, which is one line. */
  const refusalOf = (events: Event[], command: Command): string => {
    const decision = decide(fold(events), command, context);
    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
    const reason = decision.kind === 'refused' ? decision.reason : '';
    assert.doesNotMatch(reason, /\n/, 'the refusal is one line');
    return reason;
  };

  it('refuses a step the batch never ran while a step before it is unfinished, naming the first one (#1935)', () => {
    // Plan is running and implement never started: plan comes first.
    const reason = refusalOf(lanes.stuck, rewind(undefined, 'green'));
    assert.match(reason, /\bplan\b/);
    assert.doesNotMatch(reason, /\bimplement\b/);
  });

  describe('to a step the batch never reached (#1935)', () => {
    const succeeded: StepOutcome = { kind: 'succeeded', output: null };
    const done = (stepId: string, attempt = 1): Event[] => [
      scheduled(stepId, attempt),
      started(stepId, attempt),
      finishedAtNoon(stepId, attempt, succeeded),
    ];
    const rewoundTo = (toStepId: string) =>
      eventBuilders['batch.rewound']({
        batchId: 'b1',
        toStepId,
        ...by,
        shas: { 'acme/api': sha },
      });
    // The no-commit stop of a round a route brought back: the out doc said done, so its work is there.
    const noCommit =
      'the out doc says done, but the brewer made no commit since 5da06d7: the code is already on the branch';
    const stoppedOnNoCommit: Event[] = [
      ordered,
      chosen(),
      ...done('plan'),
      ...done('implement'),
      scheduled('implement', 2),
      started('implement', 2),
      finishedAtNoon('implement', 2, {
        kind: 'failed',
        retryable: false,
        reason: `blocked (divergence): ${noCommit}`,
      }),
      stuckEvent(
        { kind: 'blocked', stepId: 'implement', blockerKind: 'divergence', summary: noCommit },
        withoutAnswer,
      ),
    ];

    it('rewind to green the batch never reached goes on when implement holds finished work', () => {
      accepts(stoppedOnNoCommit, rewind(undefined, 'green'), [
        rewoundTo('green'),
        next('green', 1),
      ]);
    });

    it('goes on to the next step once the step before it finished', () => {
      const events = [
        ordered,
        chosen(),
        ...done('plan'),
        stuckEvent(
          { kind: 'deadline_passed', stepId: 'plan', deadlineAt: inAnHour },
          withoutAnswer,
        ),
      ];
      accepts(events, rewind(undefined, 'implement'), [
        rewoundTo('implement'),
        next('implement', 1),
      ]);
    });

    it('goes past a step the batch skipped, as a finished one', () => {
      const skipsGauge: Context = {
        ...context,
        recipes: fakeRecipes({
          pint: fakeRecipe({
            steps: ['gauge', 'plan', 'green'],
            checks: ['green'],
            skips: { gauge: 'recipe.testFirst' },
          }),
        }),
      };
      const events = [
        ordered,
        chosen(),
        eventBuilders['step.skipped']({ batchId: 'b1', stepId: 'gauge', when: 'recipe.testFirst' }),
        ...done('plan'),
        stuckEvent(
          { kind: 'deadline_passed', stepId: 'plan', deadlineAt: inAnHour },
          withoutAnswer,
        ),
      ];
      assert.deepStrictEqual(decide(fold(events), rewind(undefined, 'green'), skipsGauge), {
        kind: 'accepted',
        events: [rewoundTo('green'), next('green', 1)],
      });
    });

    it('rewind to a step past an unfinished step is refused and names that step', () => {
      // Plan finished, implement started and never ended: green waits for implement, not for plan.
      const events = [
        ordered,
        chosen(),
        ...done('plan'),
        scheduled('implement'),
        started('implement'),
        stuckEvent({ ...needsInput, stepId: 'implement' }),
      ];
      const reason = refusalOf(events, rewind(undefined, 'green'));
      assert.match(reason, /\bimplement\b/);
      assert.doesNotMatch(reason, /\bplan\b/);
    });

    it('refuses a step past one whose attempts all failed, naming that step', () => {
      const events = [
        ordered,
        chosen(),
        ...done('plan'),
        scheduled('implement'),
        started('implement'),
        failed('implement', 1),
        stuckEvent(
          {
            kind: 'attempts_exhausted',
            stepId: 'implement',
            attempts: 1,
            lastReason: 'tests fail',
          },
          withoutAnswer,
        ),
      ];
      assert.match(refusalOf(events, rewind(undefined, 'green')), /\bimplement\b/);
    });

    it('still rewinds to a step the batch scheduled before, to its next attempt: regression test', () => {
      accepts(stoppedOnNoCommit, rewind(undefined, 'implement'), [
        rewoundTo('implement'),
        next('implement', 3),
      ]);
    });
  });

  describe('with a note (ADR 0470)', () => {
    const note = 'The Taster found the empty list unhandled; fix it first';
    const done = (stepId: string): Event[] => [
      scheduled(stepId),
      started(stepId),
      finishedAtNoon(stepId, 1, { kind: 'succeeded', output: null }),
    ];
    // Every step of the pint recipe ran once: green is its check step.
    const ran: Event[] = [
      ordered,
      chosen(),
      ...done('plan'),
      ...done('implement'),
      ...done('green'),
      stuckEvent(needsInput),
    ];
    // The same recipe with an action after the check, which a batch ran too.
    const withAction: Context = {
      ...context,
      recipes: fakeRecipes({
        pint: fakeRecipe({
          steps: ['plan', 'implement', 'green', 'open'],
          checks: ['green'],
          actions: { open: 'openPullRequest' },
        }),
      }),
    };
    const ranAction: Event[] = [...ran.slice(0, -1), ...done('open'), stuckEvent(needsInput)];
    const rewound = (toStepId: string, withNote: boolean) =>
      eventBuilders['batch.rewound']({
        batchId: 'b1',
        toStepId,
        ...by,
        shas: { 'acme/api': sha },
        ...(withNote ? { note } : {}),
      });
    const aboutNote = /^(?=.*\bnote\b)/s;

    it('records the note on batch.rewound and schedules the step', () => {
      accepts(ran, rewind(undefined, 'implement', note), [
        rewound('implement', true),
        next('implement', 2),
      ]);
    });

    it('refuses a note on a rewind to a check step, naming the step and the note', () => {
      refuses(ran, rewind(undefined, 'green', note), /^(?=.*\bnote\b)(?=.*\bgreen\b)/s);
    });

    it('refuses a note on a rewind to an action, naming the step and the note', () => {
      const decision = decide(fold(ranAction), rewind(undefined, 'open', note), withAction);
      assert.equal(decision.kind, 'refused', JSON.stringify(decision));
      assert.match(
        decision.kind === 'refused' ? decision.reason : '',
        /^(?=.*\bnote\b)(?=.*\bopen\b)/s,
      );
    });

    it('refuses a blank note', () => {
      refuses(ran, rewind(undefined, 'implement', ' \n '), aboutNote);
    });

    it('still rewinds to a check step with no note: regression test', () => {
      accepts(ran, rewind(undefined, 'green'), [rewound('green', false), next('green', 2)]);
    });

    it('still rewinds to an action with no note: regression test', () => {
      const decision = decide(fold(ranAction), rewind(undefined, 'open'), withAction);
      assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
      assert.deepStrictEqual(
        decision.kind === 'accepted' && decision.events[0],
        rewound('open', false),
      );
    });
  });

  describe('of a sub-order', () => {
    const subOrder: Event[] = [
      eventBuilders['batch.ordered']({
        batchId: 'b0',
        order: { issue: 100 },
        routeBy: '2026-12-31T00:00:00.000Z',
      }),
      eventBuilders['order.decomposed']({
        batchId: 'b0',
        subOrders: [{ issue: 101, repo: 'acme/api' }],
        dependencies: [],
      }),
      eventBuilders['batch.ordered']({
        batchId: 'b1',
        order: { issue: 101 },
        routeBy: '2026-12-31T00:00:00.000Z',
        parentBatchId: 'b0',
      }),
      ...stuck().slice(1),
    ];

    it('records the commit of its repository', () => {
      const decision = decide(fold(subOrder), rewind(), context);
      assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    });

    it('refuses commits of other repositories', () => {
      refuses(
        subOrder,
        rewind({ 'acme/api': sha, 'acme/web': sha }),
        /sub-order 101 writes only in acme\/api/,
      );
      refuses(subOrder, rewind({ 'acme/web': sha }), /sub-order 101 writes only in acme\/api/);
    });
  });

  it('refuses when the Stuck batch does not offer it', () => {
    refuses(stuck(needsInput, ['answer', 'cancel']), rewind(), /batch b1 does not offer rewind/);
  });

  for (const [lane, events] of otherLanes('stuck')) {
    it(`refuses a batch that is ${lane}`, () => {
      refuses(events, rewind(), new RegExp(`batch b1 is ${lane}; rewind needs it stuck`));
    });
  }
});

describe('decide records who issued a human command and from where (ADR 0019)', () => {
  const from = { by: 'hubot', via: 'dashboard' } as const;
  const issuers = (events: readonly Event[]) =>
    events.flatMap((event) => ('via' in event ? [[event.type, event.by, event.via]] : []));

  for (const [name, events] of [
    ['an ordered', lanes.ordered],
    ['a Conditioning', lanes.conditioning],
  ] as const) {
    it(`by name on the recipe choice of ${name} batch`, () => {
      const decision = decide(
        fold(events),
        { kind: 'recipe', batchId: 'b1', ...from, recipe: 'nip', reason: 'x' },
        context,
      );
      assert.deepStrictEqual(decision.kind === 'accepted' && issuers(decision.events), [
        ['batch.recipe_chosen', 'hubot', 'dashboard'],
      ]);
    });
  }

  it('on a rewind', () => {
    const decision = decide(
      fold(lanes.stuck),
      { kind: 'rewind', batchId: 'b1', ...from, toStepId: 'plan', shas: { 'acme/api': sha } },
      context,
    );
    assert.deepStrictEqual(decision.kind === 'accepted' && issuers(decision.events), [
      ['batch.rewound', 'hubot', 'dashboard'],
    ]);
  });

  it('on a cancel', () => {
    const decision = decide(
      fold(lanes.brewing),
      { kind: 'cancel', batchId: 'b1', ...from },
      context,
    );
    assert.deepStrictEqual(decision.kind === 'accepted' && issuers(decision.events), [
      ['batch.cancelled', 'hubot', 'dashboard'],
    ]);
  });
});

describe('decide cancel', () => {
  const cancel: Command = { kind: 'cancel', batchId: 'b1', ...by };
  const cancelledNow = () => eventBuilders['batch.cancelled']({ batchId: 'b1', ...by, at: atNow });

  for (const lane of ['ordered', 'brewing', 'conditioning', 'stuck'] as const) {
    it(`cancels a batch that is ${lane}`, () => {
      accepts(lanes[lane], cancel, [cancelledNow()]);
    });
  }

  it('cancels a Stuck batch that does not list cancel', () => {
    accepts(stuck(needsInput, ['answer']), cancel, [cancelledNow()]);
  });

  // An attempt a cancel stops never finishes, so the cancel says when it came.
  it('records when the batch was cancelled, by the time the engine decided it', () => {
    const later = new Date('2026-10-15T12:34:56.000Z');
    const decision = decide(fold(lanes.brewing), cancel, { ...context, now: later });
    const [event] = decision.kind === 'accepted' ? decision.events : [];
    assert.equal(event?.type === 'batch.cancelled' && event.at, '2026-10-15T12:34:56.000Z');
  });

  for (const [lane, events] of otherLanes('ordered', 'brewing', 'conditioning', 'stuck')) {
    it(`refuses a batch that is ${lane}`, () => {
      refuses(
        events,
        cancel,
        new RegExp(`batch b1 is ${lane}; cancel needs it ordered, brewing, conditioning or stuck`),
      );
    });
  }
});

describe('decide take_over: a person hands a batch to another driver (ADR 0124)', () => {
  const handover = { from: 'cellar', to: 'session-7', until: '2026-10-15T12:05:00.000Z' };
  const takeOver: Command = { kind: 'take_over', batchId: 'b1', ...by, ...handover };

  for (const lane of ['ordered', 'brewing', 'conditioning', 'stuck'] as const) {
    it(`records the handover of a batch that is ${lane}, leaving its lane`, () => {
      accepts(lanes[lane], takeOver, [
        eventBuilders['batch.taken_over']({ batchId: 'b1', ...by, ...handover }),
      ]);
    });
  }

  for (const [lane, events] of otherLanes('ordered', 'brewing', 'conditioning', 'stuck')) {
    it(`refuses a batch that is ${lane}`, () => {
      refuses(
        events,
        takeOver,
        new RegExp(
          `batch b1 is ${lane}; take over needs it ordered, brewing, conditioning or stuck`,
        ),
      );
    });
  }

  it('refuses a batch that was never ordered', () => {
    refuses([], takeOver, /batch b1 was never ordered/);
  });
});

describe('nothing but an order brings an older batch back while a later one exists (ADR 0339)', () => {
  const from = { by: 'ada', via: 'terminal' } as const;
  const ended = eventBuilders['pull_request.ended']({
    batchId: 'b1',
    pullRequest,
    state: 'merged',
  });
  const later = eventBuilders['batch.ordered']({
    batchId: 'b2',
    order: { issue: 100 },
    routeBy: inAnHour,
  });
  const older: Event[] = [...lanes.on_tap, ended, later];

  for (const command of [
    { kind: 'retry', batchId: 'b1', ...from },
    { kind: 'skip', batchId: 'b1', ...from },
    { kind: 'rewind', batchId: 'b1', toStepId: 'plan', shas: {}, ...from },
    { kind: 'recipe', batchId: 'b1', recipe: 'pint', reason: 'again', ...from },
    { kind: 'lauter', batchId: 'b1', ...from },
  ] as const) {
    it(`${command.kind} refuses a batch on tap: regression test`, () => {
      refuses(older, command, /is on_tap|on tap/);
    });
  }
});

describe('decide order_again: a person orders an issue again (ADR 0105)', () => {
  const from = { by: 'ada', via: 'terminal' } as const;
  const again = (batchId: string, order: OrderRef): Command => ({
    kind: 'order_again',
    batchId,
    ...from,
    order,
  });
  const orderedAgain = (batchId: string, order: OrderRef) =>
    eventBuilders['batch.ordered']({ batchId, order, routeBy: inAnHour, at: atNow, ...from });

  describe('a Brewery issue', () => {
    it('orders it again once its batch was cancelled, recorded with who and from where', () => {
      accepts(lanes.cancelled, again('b2', { issue: 100 }), [orderedAgain('b2', { issue: 100 })]);
    });

    it('a Brewery issue with an open pull request is not ordered again', () => {
      refuses(
        lanes.on_tap,
        again('b2', { issue: 100 }),
        /^#100 is on tap with a pull request with no recorded end, https:\/\/github\.com\/acme\/api\/pull\/7: foedrum brew 100 or foedrum serve reads it if it ended; otherwise close it first$/,
      );
    });

    it('names foedrum serve alone for an older batch, whose end foedrum brew of the number does not read', () => {
      const later = eventBuilders['batch.ordered']({
        batchId: 'b2',
        order: { issue: 100 },
        routeBy: inAnHour,
      });
      refuses(
        [
          ...lanes.on_tap,
          later,
          eventBuilders['batch.cancelled']({
            at: '2026-10-15T12:00:00.000Z',
            batchId: 'b2',
            ...from,
          }),
        ],
        again('b3', { issue: 100 }),
        /no recorded end, https:\S+: foedrum serve reads it if it ended; otherwise close it first$/,
      );
    });

    it('names only the pull request with no recorded end, of two', () => {
      const other = 'https://github.com/acme/web/pull/8';
      const events: Event[] = [
        ...brewing(),
        onTapWith([pullRequest, other]),
        eventBuilders['pull_request.ended']({ batchId: 'b1', pullRequest, state: 'merged' }),
      ];
      refuses(events, again('b2', { issue: 100 }), /no recorded end, https:\S+\/web\/pull\/8:/);
    });

    it('orders it again once its batch on tap has no pull request, such as an approved plan: regression test', () => {
      const plan: Event[] = [...brewing(), onTapWith([])];
      accepts(plan, again('b2', { issue: 100 }), [orderedAgain('b2', { issue: 100 })]);
    });

    for (const state of ['merged', 'closed'] as const) {
      it(`orders it again once its pull request is recorded ${state}: regression test`, () => {
        const ended = eventBuilders['pull_request.ended']({ batchId: 'b1', pullRequest, state });
        accepts([...lanes.on_tap, ended], again('b2', { issue: 100 }), [
          orderedAgain('b2', { issue: 100 }),
        ]);
      });
    }

    it("orders it though another issue's pull request is open: regression test", () => {
      accepts(lanes.on_tap, again('c1', { issue: 101 }), [orderedAgain('c1', { issue: 101 })]);
    });

    it('orders an issue that never had a batch', () => {
      accepts([], again('b1', { issue: 100 }), [orderedAgain('b1', { issue: 100 })]);
    });

    for (const lane of ['ordered', 'brewing', 'conditioning', 'stuck'] as const) {
      it(`refuses it while its batch is ${lane}`, () => {
        refuses(lanes[lane], again('b2', { issue: 100 }), new RegExp(`^#100 is still ${lane}$`));
      });
    }

    it('looks only at the batches of that issue', () => {
      accepts(lanes.brewing, again('b2', { issue: 101 }), [orderedAgain('b2', { issue: 101 })]);
    });

    it('refuses a sub-order: its decomposition orders it', () => {
      const decomposed = eventBuilders['order.decomposed']({
        batchId: 'b1',
        subOrders: [{ issue: 101, repo: 'acme/api' }],
        dependencies: [],
      });
      refuses(
        [ordered, decomposed],
        again('b2', { issue: 101 }),
        /^issue #101 is a sub-order of #100; its decomposition orders it$/,
      );
    });

    it('refuses a batch id the log has', () => {
      refuses(lanes.cancelled, again('b1', { issue: 100 }), /batch b1 was already ordered/);
    });

    it("refuses a live batch's own id as ordered before, not as live", () => {
      refuses(lanes.brewing, again('b1', { issue: 100 }), /batch b1 was already ordered/);
    });

    it('refuses it while a later batch is live, past one that ended', () => {
      const b2 = eventBuilders['batch.ordered']({
        batchId: 'b2',
        order: { issue: 100 },
        routeBy: '2026-12-31T00:00:00.000Z',
      });
      refuses([...lanes.cancelled, b2], again('b3', { issue: 100 }), /^#100 is still ordered$/);
    });
  });

  describe('a target-repository issue', () => {
    const web = { issue: 7, repo: 'acme/web' } as const;
    const webOrderedAs = (batchId: string) =>
      eventBuilders['batch.ordered']({ batchId, order: web, routeBy: inAnHour });
    const webOrdered = webOrderedAs('web-7');
    const webCancelled: Event[] = [
      webOrdered,
      eventBuilders['batch.cancelled']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: 'web-7',
        by: 'octocat',
        via: 'plugin',
      }),
    ];
    /** The ledger's record of `effect` of batch web-7, with its `result`. */
    const appliedWith = (effect: string, result: unknown) =>
      eventBuilders['effect.applied']({
        key: effectKey.encode({ batchId: 'web-7', effect }),
        result,
      });
    const applied = (...effects: string[]): Event[] =>
      effects.map((effect) => appliedWith(effect, null));
    const released = applied('release.label', 'release.comment', 'release.intake', 'release.ref');
    // A cancel closes the Brewery issue the batch opened, with a comment.
    const releasedWithOrder = applied(
      'release.label',
      'release.comment',
      'release.intake',
      'release.order_comment',
      'release.order',
      'release.ref',
    );

    it('orders it again once its batch was cancelled and its claim released', () => {
      accepts([...webCancelled, ...released], again('web-7-2', web), [
        orderedAgain('web-7-2', web),
      ]);
    });

    it('refuses its Brewery issue as a Brewery issue: the claimed issue is ordered by its alias (ADR 0144)', () => {
      const opened = appliedWith('order.issue', 200);
      const events = [...webCancelled, opened, ...releasedWithOrder];
      refuses(
        events,
        again('200-1', { issue: 200 }),
        /^issue #200 is the order of acme\/web#7; foedrum order 200 orders it again$/,
      );
      accepts(events, again('201-1', { issue: 201 }), [orderedAgain('201-1', { issue: 201 })]);
    });

    it('orders a target issue whose number is that of a Brewery issue that is an order', () => {
      const opened = appliedWith('order.issue', 200);
      const api = { issue: 200, repo: 'acme/api' } as const;
      accepts([...webCancelled, opened, ...releasedWithOrder], again('api-200', api), [
        orderedAgain('api-200', api),
      ]);
    });

    it('compares its repository ignoring case', () => {
      refuses(
        [webOrdered],
        again('web-7-2', { issue: 7, repo: 'Acme/Web' }),
        /^Acme\/Web#7 is still ordered$/,
      );
    });

    it('refuses it while its batch is live', () => {
      refuses([webOrdered], again('web-7-2', web), /^acme\/web#7 is still ordered$/);
    });

    it('refuses it while a later batch is live, past one that ended and was released', () => {
      const later = webOrderedAs('web-7-2');
      const events = [...webCancelled, ...released, later];
      const refused = /^acme\/web#7 is still ordered$/;
      refuses(events, again('web-7-3', web), refused);
      refuses(events, { kind: 'order', batchId: 'web-7-3', order: web }, refused);
    });

    it("refuses the intake's order of a live batch's own id as ordered before", () => {
      refuses([webOrdered], { kind: 'order', batchId: 'web-7', order: web }, /already ordered/);
    });

    it("refuses the intake's order of it the same way, so a terminal and serve never order it twice", () => {
      refuses(
        [webOrdered],
        { kind: 'order', batchId: 'web-7-2', order: web },
        /^acme\/web#7 is still ordered$/,
      );
    });

    it('refuses it while the release of its claim is still due', () => {
      for (const events of [
        webCancelled,
        [...webCancelled, ...applied('release.label', 'release.comment')],
      ]) {
        refuses(
          events,
          again('web-7-2', web),
          /^the release of the claim of acme\/web#7 is still due: foedrum serve applies it, then foedrum order web#7 again$/,
        );
      }
    });

    /** Batch web-7 on tap with its pull request, after its one step succeeded. */
    const webOnTap = (): Event[] => {
      const ref = { batchId: 'web-7', stepId: 'patch', attempt: 1 };
      return [
        webOrdered,
        recipeChosenBy.label({ batchId: 'web-7', recipe: 'nip', reason: 'r' }),
        eventBuilders['step.scheduled']({ ...ref, deadlineAt: inAnHour }),
        eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
        eventBuilders['step.finished']({
          at: '2026-10-15T12:00:00.000Z',
          ...ref,
          outcome: { kind: 'succeeded', output: null },
        }),
        eventBuilders['batch.on_tap']({ batchId: 'web-7', pullRequests: [pullRequest] }),
      ];
    };
    const webEnded = (state: 'merged' | 'closed') =>
      eventBuilders['pull_request.ended']({ batchId: 'web-7', pullRequest, state });

    it('refuses it while a pull request of its batch on tap has no recorded end', () => {
      const onTapEvents = webOnTap();
      refuses(
        onTapEvents,
        again('web-7-2', web),
        /^acme\/web#7 holds its claim until its pull requests end$/,
      );
      accepts([...onTapEvents, webEnded('closed'), ...released], again('web-7-2', web), [
        orderedAgain('web-7-2', web),
      ]);
    });

    it('refuses it after a merge until the release closed its Brewery issue too (ADR 0144)', () => {
      const withOrder: Event[] = [
        ...webOnTap(),
        webEnded('merged'),
        // The Brewery issue the batch opened, as the ledger recorded it.
        appliedWith('order.issue', 200),
        ...released,
      ];
      refuses(
        withOrder,
        again('web-7-2', web),
        /^the release of the claim of #200 is still due: foedrum serve applies it, then foedrum order 200 again$/,
      );
      accepts([...withOrder, ...applied('release.order')], again('web-7-2', web), [
        orderedAgain('web-7-2', web),
      ]);
    });

    it('never counts a Brewery issue of the same number', () => {
      const brewery7 = eventBuilders['batch.ordered']({
        batchId: 'b1',
        order: { issue: 7 },
        routeBy: '2026-12-31T00:00:00.000Z',
      });
      accepts([brewery7], again('web-7', web), [orderedAgain('web-7', web)]);
    });

    it('never counts an issue of the same number in another repository', () => {
      const api = { issue: 7, repo: 'acme/api' } as const;
      accepts([webOrdered], again('api-7', api), [orderedAgain('api-7', api)]);
      const intake = { kind: 'order', batchId: 'api-7', order: api } as const;
      accepts([webOrdered], intake, [
        eventBuilders['batch.ordered']({
          batchId: 'api-7',
          order: api,
          routeBy: inAnHour,
          at: atNow,
        }),
      ]);
    });

    it('is never counted for a Brewery issue of the same number', () => {
      accepts([webOrdered], again('7-1', { issue: 7 }), [orderedAgain('7-1', { issue: 7 })]);
    });
  });
});

describe('decide: a step its recipe file no longer has (review of #151)', () => {
  // The step was renamed in the file under the running batch: the real Recipe has no "plan".
  const loaded = loadRecipes({
    recipes: [
      { path: 'recipes/pint.jsonc', text: recipeText('pint', [brewerStep(undefined, 'malt')]) },
    ],
    brewers: [{ path: 'brewers/malt.md', text: brewerText('malt') }],
  });
  assert.ok(loaded.valid);
  const renamed: Context = { ...context, recipes: loaded.recipes };
  const diverged = stuckOn({
    kind: 'blocked',
    stepId: 'plan',
    blockerKind: 'divergence',
    summary: 'recipe pint has no step plan any more: its file changed under the batch',
  });
  const finished = (outcome: StepOutcome) => finishedNow('plan', 1, outcome);
  const decided = (command: Command) => decide(fold(brewing()), command, renamed);

  for (const outcome of [
    { kind: 'succeeded', output: null },
    { kind: 'failed', retryable: true, reason: 'tests fail' },
    { kind: 'cancelled' },
  ] as const satisfies readonly StepOutcome[]) {
    it(`records a ${outcome.kind} attempt and makes the batch Stuck on the divergence`, () => {
      const finish = { kind: 'finish', batchId: 'b1', stepId: 'plan', attempt: 1 } as const;
      assert.deepStrictEqual(decided({ ...finish, ending: outcome }), {
        kind: 'accepted',
        events: [finished(outcome), diverged],
      });
    });
  }

  for (const kind of ['retry', 'skip'] as const) {
    it(`refuses a ${kind} of the step that left the recipe, naming it`, () => {
      const stuckState = fold([...brewing(), diverged]);
      const decision = decide(stuckState, { kind, batchId: 'b1', ...by }, renamed);
      assert.deepStrictEqual(decision, { kind: 'refused', reason: 'recipe pint has no step plan' });
    });
  }

  it('records a lost attempt and makes the batch Stuck on the divergence', () => {
    const reason = 'the lease of runner-1 expired at 2026-10-15T11:59:00.000Z';
    assert.deepStrictEqual(
      decided({ kind: 'lose', batchId: 'b1', stepId: 'plan', attempt: 1, reason }),
      {
        kind: 'accepted',
        events: [
          finished({ kind: 'failed', retryable: true, reason: `the attempt was lost: ${reason}` }),
          diverged,
        ],
      },
    );
  });
});

describe('decide: the recipe files are done with no pull request (ADR 0053, #148)', () => {
  const loaded = loadRecipes({
    recipes: [
      { path: 'recipes/pint.jsonc', text: recipeText('pint', [brewerStep('plan', 'malt')]) },
    ],
    brewers: [{ path: 'brewers/malt.md', text: brewerText('malt') }],
  });
  assert.ok(loaded.valid);

  it('puts the batch on tap with no pull request after the last step', () => {
    const finish = { kind: 'finish', batchId: 'b1', stepId: 'plan', attempt: 1 } as const;
    const succeeded = { kind: 'succeeded', output: null } as const;
    assert.deepStrictEqual(
      decide(
        fold(brewing()),
        { ...finish, ending: succeeded },
        { ...context, recipes: loaded.recipes },
      ),
      {
        kind: 'accepted',
        events: [finishedNow('plan', 1, succeeded), onTapWith([])],
      },
    );
  });

  /** A plan of one sub-order, as the Brewmaster's out doc gives it. */
  const plan = {
    status: 'done',
    summary: 'Planned',
    assumptions: ['One sub-order is enough.'],
    subOrders: [
      {
        id: 'one',
        title: 'One',
        repo: 'acme/api',
        size: { lines: 10, mechanism: 'a flag' },
        doneWhen: ['a test passes'],
        touches: [{ path: 'src' }],
        recipe: 'nip',
        why: 'small',
        ready: true,
      },
    ],
  };

  it('makes the batch Stuck for a review of its plan when its last step wrote one, in place of on tap (#658)', () => {
    const finish = { kind: 'finish', batchId: 'b1', stepId: 'plan', attempt: 2 } as const;
    const succeeded = { kind: 'succeeded', output: plan } as const;
    assert.deepStrictEqual(
      decide(
        fold(brewing('plan', 2)),
        { ...finish, ending: succeeded },
        { ...context, recipes: loaded.recipes },
      ),
      {
        kind: 'accepted',
        events: [
          finishedNow('plan', 2, succeeded),
          stuckOn({ kind: 'plan_review', stepId: 'plan', attempt: 2 }, [
            'approve',
            'lauter',
            'retry',
            'recipe',
            'cancel',
          ]),
        ],
      },
    );
  });

  it('plans again in an attempt of its own on retry, not as a retry of the plan that succeeded (#658)', () => {
    const planned = finishedAtNoon('plan', 2, { kind: 'succeeded', output: plan });
    const review = stuckOn({ kind: 'plan_review', stepId: 'plan', attempt: 2 }, [
      'retry',
      'recipe',
      'cancel',
    ]);
    assert.deepStrictEqual(
      decide(
        fold([...brewing('plan', 2), planned, review]),
        { kind: 'retry', batchId: 'b1', ...by },
        { ...context, recipes: loaded.recipes },
      ),
      {
        kind: 'accepted',
        events: [
          resumed('retry'),
          // The brewer's deadline, 30 minutes on; no retry, so a new session.
          scheduled('plan', 3, '2026-10-15T12:30:00.000Z'),
        ],
      },
    );
  });

  it('puts a batch on tap whose plan came from the recipe before its recipe now (#658)', () => {
    const recipes = fakeRecipes({
      mash: fakeRecipe({ steps: ['plan'], pullRequests: [] }),
      porter: fakeRecipe({ steps: ['notes'], pullRequests: [] }),
    });
    const planned = finishedAtNoon('plan', 1, { kind: 'succeeded', output: plan });
    // A person chose another recipe while the plan waited for review.
    const rerouted = recipeChosenBy.human({
      batchId: 'b1',
      recipe: 'porter',
      reason: 'feature label',
      ...by,
    });
    const events = [
      ordered,
      chosen('mash'),
      scheduled('plan'),
      started('plan'),
      planned,
      rerouted,
      scheduled('notes'),
      started('notes'),
    ];
    const notes = { status: 'done', summary: 'Noted', assumptions: [] };
    const decision = decide(
      fold(events),
      {
        kind: 'finish',
        batchId: 'b1',
        stepId: 'notes',
        attempt: 1,
        ending: { kind: 'succeeded', output: notes },
      },
      { ...context, recipes },
    );
    assert.deepStrictEqual(decision.kind === 'accepted' && decision.events.at(-1), onTapWith([]));
  });

  it('keeps a recorded batch on tap with a plan on tap: regression test (#658)', () => {
    const planned = finishedAtNoon('plan', 1, { kind: 'succeeded', output: plan });
    const onTap = onTapWith([]);
    assert.deepStrictEqual(fold([...brewing(), planned, onTap]).batches.get('b1')?.lane, {
      kind: 'on_tap',
      pullRequests: [],
    });
  });

  it('still puts a batch with no plan and no pull request on tap: regression test (ADR 0059)', () => {
    const finish = { kind: 'finish', batchId: 'b1', stepId: 'plan', attempt: 1 } as const;
    const report = { status: 'done', summary: 'Read it', assumptions: ['Nothing to build.'] };
    const succeeded = { kind: 'succeeded', output: report } as const;
    const decision = decide(
      fold(brewing()),
      { ...finish, ending: succeeded },
      { ...context, recipes: loaded.recipes },
    );
    assert.deepStrictEqual(decision.kind === 'accepted' && decision.events.at(-1), onTapWith([]));
  });

  it('puts a batch whose last step wrote a plan on tap with its pull request: regression test (ADR 0071)', () => {
    const decision = decide(
      fold(brewing('patch', 1, 'nip')),
      {
        kind: 'finish',
        batchId: 'b1',
        stepId: 'patch',
        attempt: 1,
        ending: { kind: 'succeeded', output: plan },
      },
      context,
    );
    assert.deepStrictEqual(
      decision.kind === 'accepted' && decision.events.at(-1),
      onTapWith([pullRequest]),
    );
  });
});

describe('decide: an onBlocked route of a recipe file (ADR 0064)', () => {
  // Loaded in each test, so a recipe that does not load fails the test, not the suite.
  const withRoute = (when?: string, maxRounds = 1): Context => {
    const loaded = loadRecipes({
      recipes: [
        {
          path: 'recipes/pale.jsonc',
          text: recipeText(
            'pale',
            [
              brewerStep('gauge', 'malt', when === undefined ? {} : { when }),
              brewerStep('implement', 'malt', {
                onBlocked: { findings: { goto: 'gauge', maxRounds } },
              }),
            ],
            { testFirst: false },
          ),
        },
      ],
      brewers: [{ path: 'brewers/malt.md', text: brewerText('malt') }],
    });
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('; '));
    return { ...context, recipes: loaded.recipes };
  };
  const routed = recipeChosenBy.router({
    batchId: 'b1',
    recipe: 'pale',
    recipeType: 'brew',
    reason: 'small',
  });
  const succeeded = { kind: 'succeeded', output: null } as const;
  const done = (stepId: string, attempt = 1): Event[] => [
    scheduled(stepId, attempt),
    started(stepId, attempt),
    finishedAtNoon(stepId, attempt, succeeded),
  ];
  const finding = (n: number) =>
    ({
      file: 'src/poll.ts',
      line: n,
      severity: 'major',
      why: `no deadline ${n}`,
      introduced: true,
      confidence: 0.9,
    }) as const;
  const blocked = {
    kind: 'blocked',
    blockerKind: 'findings',
    summary: 'the test is wrong',
    findings: [
      finding(1),
      { severity: 'minor', why: 'a long name', introduced: false, confidence: 0.5 },
    ],
  } as const;
  const finish = (attempt: number, ending: Ending = blocked): Command => ({
    kind: 'finish',
    batchId: 'b1',
    stepId: 'implement',
    attempt,
    ending,
  });
  // With the Taster's findings, which a later report counts.
  const recorded = (attempt: number) =>
    eventBuilders['step.finished']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: 'b1',
      stepId: 'implement',
      attempt,
      outcome: {
        kind: 'failed',
        retryable: false,
        reason: 'blocked (findings): the test is wrong',
      },
      findings: { kept: blocked.findings.map(stored), more: 0 },
    });
  const findings = { from: 'implement', why: 'findings' } as const;
  const inHalfAnHour = '2026-10-15T12:30:00.000Z';
  /** Attempt `attempt` of gauge, scheduled back along the findings route. */
  const backToGauge = (attempt: number, deadlineAt?: string) =>
    scheduled('gauge', attempt, deadlineAt, { route: findings });

  it('goes back along the route, recording it on the schedule, then is Stuck with the open findings (ADR 0192)', () => {
    const firstRound = [
      ordered,
      routed,
      ...done('gauge'),
      scheduled('implement'),
      started('implement'),
    ];
    assert.deepStrictEqual(decide(fold(firstRound), finish(1), withRoute()), {
      kind: 'accepted',
      events: [recorded(1), backToGauge(2, inHalfAnHour)],
    });
    const secondRound: Event[] = [
      ...firstRound,
      recorded(1),
      backToGauge(2),
      started('gauge', 2),
      finishedAtNoon('gauge', 2, succeeded),
      scheduled('implement', 2),
      started('implement', 2),
    ];
    assert.deepStrictEqual(decide(fold(secondRound), finish(2), withRoute()), {
      kind: 'accepted',
      events: [
        recorded(2),
        stuckOn(
          {
            kind: 'blocked',
            stepId: 'implement',
            blockerKind: 'findings',
            summary: 'the test is wrong',
            roundsOut: { rounds: 1, open: blocked.findings.map(stored), more: 0 },
          },
          all,
        ),
      ],
    });
  });

  /** The batch in the last round its route allows: the next blocked finish makes it Stuck. */
  const lastRound = (): Event[] => [
    ordered,
    routed,
    ...done('gauge'),
    scheduled('implement'),
    started('implement'),
    recorded(1),
    backToGauge(2),
    started('gauge', 2),
    finishedAtNoon('gauge', 2, succeeded),
    scheduled('implement', 2),
    started('implement', 2),
  ];
  /** The Stuck reason's roundsOut when the last round ends blocked with `ending`. */
  const roundsOutOf = (ending: Ending) => {
    const decision = decide(fold(lastRound()), finish(2, ending), withRoute());
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    const stuck = decision.kind === 'accepted' ? decision.events.at(-1) : undefined;
    assert.ok(
      stuck?.type === 'batch.stuck' && stuck.reason.kind === 'blocked',
      JSON.stringify(stuck),
    );
    return stuck.reason.roundsOut;
  };

  it('records the rounds and no open finding for a blocked brewer that wrote none, as a Cellarman does (review of #508)', () => {
    const { findings: _, ...none } = blocked;
    assert.deepStrictEqual(roundsOutOf(none), { rounds: 1, open: [], more: 0 });
  });

  it('records the rounds the route used, not a fixed one (review of #508)', () => {
    const round = (attempt: number): Event[] => [
      recorded(attempt - 1),
      backToGauge(attempt),
      started('gauge', attempt),
      finishedAtNoon('gauge', attempt, succeeded),
      scheduled('implement', attempt),
      started('implement', attempt),
    ];
    const twoRounds = [
      ordered,
      routed,
      ...done('gauge'),
      scheduled('implement'),
      started('implement'),
      ...round(2),
      ...round(3),
    ];
    const decision = decide(fold(twoRounds), finish(3), withRoute(undefined, 2));
    const stuck = decision.kind === 'accepted' ? decision.events.at(-1) : undefined;
    assert.ok(
      stuck?.type === 'batch.stuck' && stuck.reason.kind === 'blocked',
      JSON.stringify(decision),
    );
    assert.equal(stuck.reason.roundsOut?.rounds, 2);
  });

  it('keeps a finding whose file or why starts with whitespace, on one line as the status comment reads it (review of #508)', () => {
    const padded = {
      ...finding(1),
      file: `${' '.repeat(1_000)}src/poll.ts`,
      why: `${'\n'.repeat(1_000)}no  deadline\n\tat all`,
    };
    assert.deepStrictEqual(roundsOutOf({ ...blocked, findings: [padded] }), {
      rounds: 1,
      open: [{ ...stored(padded), file: 'src/poll.ts', why: 'no deadline at all' }],
      more: 0,
    });
  });

  it('keeps ten open findings of the last round, cut as the status comment reads them, and counts the rest (ADR 0192)', () => {
    const lastRound = [
      ordered,
      routed,
      ...done('gauge'),
      scheduled('implement'),
      started('implement'),
      recorded(1),
      backToGauge(2),
      started('gauge', 2),
      finishedAtNoon('gauge', 2, succeeded),
      scheduled('implement', 2),
      started('implement', 2),
    ] satisfies Event[];
    const long = { ...finding(12), file: `src/${'a'.repeat(2_000)}.ts`, why: 'x'.repeat(2_000) };
    const many = [long, ...Array.from({ length: 11 }, (_, n) => finding(n + 1))];
    const decision = decide(
      fold(lastRound),
      finish(2, { ...blocked, findings: many }),
      withRoute(),
    );
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    const stuck = decision.kind === 'accepted' ? decision.events.at(-1) : undefined;
    assert.ok(
      stuck?.type === 'batch.stuck' && stuck.reason.kind === 'blocked',
      JSON.stringify(stuck),
    );
    assert.deepStrictEqual(stuck.reason.roundsOut, {
      rounds: 1,
      open: [
        { ...stored(long), file: long.file.slice(0, 1_000), why: long.why.slice(0, 1_000) },
        ...many.slice(1, 10).map(stored),
      ],
      more: 2,
    });
  });

  /** The step.finished the batch's first round records when it ends with `ending`. */
  const finishedOf = (ending: Ending) => {
    const firstRound = [
      ordered,
      routed,
      ...done('gauge'),
      scheduled('implement'),
      started('implement'),
    ];
    const decision = decide(fold(firstRound), finish(1, ending), withRoute());
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    const finished = decision.kind === 'accepted' ? decision.events[0] : undefined;
    assert.ok(finished?.type === 'step.finished', JSON.stringify(finished));
    return finished;
  };

  it("records a blocked Taster's findings on its step.finished, the first 100 cut as a Stuck reason's, and counts the rest (ADR 0221)", () => {
    const long = { ...finding(1), file: ` src/${'a'.repeat(2_000)}.ts`, why: 'x\n'.repeat(1_000) };
    const many = [long, ...Array.from({ length: 100 }, (_, n) => finding(n + 2))];
    assert.deepStrictEqual(finishedOf({ ...blocked, findings: many }).findings, {
      kept: [
        { ...stored(long), file: long.file.trim().slice(0, 1_000), why: 'x '.repeat(500) },
        ...many.slice(1, 100).map(stored),
      ],
      more: 1,
    });
  });

  it('records no findings for a blocked brewer that wrote none, nor for a failure (ADR 0221)', () => {
    const { findings: _, ...none } = blocked;
    assert.equal('findings' in finishedOf(none), false);
    assert.equal(
      'findings' in
        finishedOf({ kind: 'failed', retryable: false, reason: 'the check green failed' }),
      false,
    );
  });

  it('makes the batch Stuck on a divergence when the route goes back to a skipped step', () => {
    const skippedGauge: Event[] = [
      ordered,
      routed,
      eventBuilders['step.skipped']({ batchId: 'b1', stepId: 'gauge', when: 'recipe.testFirst' }),
      scheduled('implement'),
      started('implement'),
    ];
    assert.deepStrictEqual(decide(fold(skippedGauge), finish(1), withRoute('recipe.testFirst')), {
      kind: 'accepted',
      events: [
        recorded(1),
        stuckOn({
          kind: 'blocked',
          stepId: 'implement',
          blockerKind: 'divergence',
          summary: 'step implement routes back to step gauge, which was skipped',
        }),
      ],
    });
  });
});

describe('decide: a when that is false skips its step (ADR 0064)', () => {
  // The pale recipe commits nothing, so testFirst resolves off: gauge and tidy are skipped.
  // Loaded in each test, so a recipe that does not load fails the test, not the suite.
  const pale = (): Context => {
    const loaded = loadRecipes({
      recipes: [
        {
          path: 'recipes/pale.jsonc',
          text: recipeText('pale', [
            brewerStep('gauge', 'malt', { when: 'recipe.testFirst' }),
            brewerStep('plan', 'malt'),
            brewerStep('tidy', 'malt', { when: 'recipe.testFirst' }),
          ]),
        },
        {
          path: 'recipes/mild.jsonc',
          text: recipeText('mild', [brewerStep('gauge', 'malt', { when: 'recipe.testFirst' })]),
        },
      ],
      brewers: [{ path: 'brewers/malt.md', text: brewerText('malt') }],
    });
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    return { ...context, recipes: loaded.recipes };
  };
  const decided = (events: Event[], command: Command) => decide(fold(events), command, pale());
  const skipped = (stepId: string) =>
    eventBuilders['step.skipped']({ batchId: 'b1', stepId, when: 'recipe.testFirst' });
  const inHalfAnHour = '2026-10-15T12:30:00.000Z';
  const planNext = scheduled('plan', 1, inHalfAnHour);
  const routed = (recipe: string) =>
    recipeChosenBy.router({ batchId: 'b1', recipe, recipeType: 'brew', reason: 'small' });
  const route = (recipe: string): Command => ({
    kind: 'route',
    batchId: 'b1',
    recipe,
    reason: 'small',
    source: 'router',
  });
  const atPlan = [ordered, routed('pale'), skipped('gauge'), scheduled('plan'), started('plan')];
  const succeeded = { kind: 'succeeded', output: null } as const;

  it('records the skipped first step and schedules the next one', () => {
    assert.deepStrictEqual(decided([ordered], route('pale')), {
      kind: 'accepted',
      events: [routed('pale'), skipped('gauge'), planNext],
    });
  });

  it('skips the step after one that succeeded, and is done after the last', () => {
    const finish = { kind: 'finish', batchId: 'b1', stepId: 'plan', attempt: 1 } as const;
    assert.deepStrictEqual(decided(atPlan, { ...finish, ending: succeeded }), {
      kind: 'accepted',
      events: [finishedNow('plan', 1, succeeded), skipped('tidy'), onTapWith([])],
    });
  });

  it('puts a batch whose every step is skipped on tap', () => {
    assert.deepStrictEqual(decided([ordered], route('mild')), {
      kind: 'accepted',
      events: [routed('mild'), skipped('gauge'), onTapWith([])],
    });
  });

  it("skips the step after one a human skipped, and the first step of a human's recipe", () => {
    const stuckPlan = [
      ...atPlan,
      stuckEvent({ kind: 'waiting_for_session', stepId: 'plan' }, withoutAnswer),
    ];
    assert.deepStrictEqual(decided(stuckPlan, { kind: 'skip', batchId: 'b1', ...by }), {
      kind: 'accepted',
      events: [resumed('skip'), skipped('tidy'), onTapWith([])],
    });
    const recipe: Command = {
      kind: 'recipe',
      batchId: 'b1',
      recipe: 'pale',
      reason: 'again',
      ...by,
    };
    assert.deepStrictEqual(decided(stuckPlan, recipe), {
      kind: 'accepted',
      events: [
        recipeChosenBy.human({
          batchId: 'b1',
          recipe: 'pale',
          recipeType: 'brew',
          reason: 'again',
          ...by,
        }),
        resumed('recipe'),
        skipped('gauge'),
        scheduled('plan', 2, inHalfAnHour),
      ],
    });
  });
});

describe('decide: on tap with the pull request of the openPullRequest step (ADR 0071)', () => {
  const opened = 'https://github.com/acme/api/pull/12';
  const open = 'open-pull-request';
  const ale = (skips: Record<string, string> = {}) => ({
    ...context,
    recipes: fakeRecipes({
      ale: fakeRecipe({
        steps: ['plan', open],
        actions: { [open]: 'openPullRequest' },
        skips,
        pullRequests: [],
      }),
    }),
  });
  const recorded = eventBuilders['effect.applied']({
    key: JSON.stringify(['b1', 'pull_request']),
    result: opened,
  });
  const finish = {
    kind: 'finish',
    batchId: 'b1',
    stepId: open,
    attempt: 1,
    ending: { kind: 'succeeded', output: { pullRequest: opened } },
  } as const;
  const finished = finishedNow(open, 1, {
    kind: 'succeeded',
    output: { pullRequest: opened },
  });

  it('goes on tap with the pull request the ledger recorded for the batch', () => {
    assert.deepStrictEqual(decide(fold([...brewing(open, 1, 'ale'), recorded]), finish, ale()), {
      kind: 'accepted',
      events: [finished, onTapWith([opened])],
    });
  });

  it('refuses to go on tap without it', () => {
    assert.deepStrictEqual(decide(fold(brewing(open, 1, 'ale')), finish, ale()), {
      kind: 'refused',
      reason: `batch b1 goes on tap only with the pull request of its step ${open}, and the ledger has none`,
    });
  });

  it('goes on tap without one when its when skipped the step', () => {
    const when = 'recipe.testFirst';
    const done = {
      kind: 'finish',
      batchId: 'b1',
      stepId: 'plan',
      attempt: 1,
      ending: { kind: 'succeeded', output: null },
    } as const;
    assert.deepStrictEqual(decide(fold(brewing('plan', 1, 'ale')), done, ale({ [open]: when })), {
      kind: 'accepted',
      events: [
        finishedNow('plan', 1, { kind: 'succeeded', output: null }),
        eventBuilders['step.skipped']({ batchId: 'b1', stepId: open, when }),
        onTapWith([]),
      ],
    });
  });

  it('refuses a skip of the step, which would put the batch on tap without it', () => {
    const blocked: StuckReason = {
      kind: 'deadline_passed',
      stepId: open,
      deadlineAt: '2026-10-15T11:00:00.000Z',
    };
    const events = [...brewing(open, 1, 'ale'), stuckEvent(blocked, withoutAnswer)];
    assert.deepStrictEqual(decide(fold(events), { kind: 'skip', batchId: 'b1', ...by }, ale()), {
      kind: 'refused',
      reason: `batch b1 goes on tap only with the pull request of its step ${open}, and the ledger has none`,
    });
  });
});

describe('decide: an interactive step waits for a session (ADR 0222)', () => {
  const sessions: Context = {
    ...context,
    recipes: fakeRecipes({
      lauter: fakeRecipe({ steps: ['lauter', 'plan'], interactive: ['lauter'] }),
      pint: fakeRecipe({ steps: ['plan', 'implement'] }),
    }),
  };
  const routed: Event[] = [ordered, chosen('lauter')];
  const awaitSession = (stepId = 'lauter', attempt = 1): Command => ({
    kind: 'await_session',
    batchId: 'b1',
    stepId,
    attempt,
  });
  const waiting = stuckOn({ kind: 'waiting_for_session', stepId: 'lauter' });
  const decided = (events: Event[], command: Command) => decide(fold(events), command, sessions);
  const accepted = (events: Event[], command: Command, expected: Event[]) =>
    assert.deepStrictEqual(decided(events, command), { kind: 'accepted', events: expected });
  const refused = (events: Event[], command: Command, reason: RegExp) => {
    const decision = decided(events, command);
    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
    assert.match(decision.kind === 'refused' ? decision.reason : '', reason);
  };

  it('parks the scheduled attempt of an interactive step Stuck, waiting for a session, with a reminder', () => {
    accepted([...routed, scheduled('lauter')], awaitSession(), [waiting]);
  });

  it('refuses it for a step that is not interactive', () => {
    const events = [ordered, chosen('lauter'), scheduled('plan')];
    refused(events, awaitSession('plan'), /step plan of batch b1 is not interactive/);
  });

  it('refuses it for an attempt that started, or one that is not the latest', () => {
    refused([...routed, scheduled('lauter'), started('lauter')], awaitSession(), /has started/);
    refused([...routed, scheduled('lauter')], awaitSession('lauter', 2), /not the latest/);
  });

  it('makes the batch wait for a session again, never retrying by itself, when the session closes without an out doc', () => {
    const events = [...routed, scheduled('lauter'), started('lauter')];
    const ending: Ending = { kind: 'failed', retryable: true, reason: 'no out doc' };
    accepted(events, { kind: 'finish', batchId: 'b1', stepId: 'lauter', attempt: 1, ending }, [
      finishedNow('lauter', 1, { kind: 'failed', retryable: true, reason: 'no out doc' }),
      waiting,
    ]);
  });

  it('makes a lost attempt of an interactive step wait for a session too', () => {
    const events = [...routed, scheduled('lauter'), started('lauter')];
    const lose: Command = {
      kind: 'lose',
      batchId: 'b1',
      stepId: 'lauter',
      attempt: 1,
      reason: 'x',
    };
    const decision = decided(events, lose);
    assert.equal(decision.kind, 'accepted');
    assert.deepStrictEqual(decision.kind === 'accepted' && decision.events.at(-1), waiting);
  });

  it('counts an attempt that a wait for a session abandoned before it started against no retry', () => {
    // Attempt 1 was parked, a person retried it, and attempt 2's session closed without an out doc.
    const events = [
      ...routed,
      scheduled('lauter'),
      waiting,
      resumed('retry'),
      retried('lauter', 2),
      started('lauter', 2),
    ];
    const ending: Ending = { kind: 'failed', retryable: true, reason: 'no out doc' };
    const decision = decided(events, {
      kind: 'finish',
      batchId: 'b1',
      stepId: 'lauter',
      attempt: 2,
      ending,
    });
    assert.equal(decision.kind, 'accepted');
    assert.deepStrictEqual(decision.kind === 'accepted' && decision.events.at(-1), waiting);
  });

  it('counts no never-started attempt that any Stuck abandoned against a retry', () => {
    const stopped = stuckOn({ kind: 'stopped', stepId: 'plan', ...by });
    const events = [
      ordered,
      chosen('pint'),
      scheduled('plan'),
      stopped,
      resumed('retry'),
      retried('plan', 2),
      started('plan', 2),
    ];
    const ending: Ending = { kind: 'failed', retryable: true, reason: 'tests fail' };
    const decision = decided(events, {
      kind: 'finish',
      batchId: 'b1',
      stepId: 'plan',
      attempt: 2,
      ending,
    });
    assert.equal(decision.kind, 'accepted');
    assert.deepStrictEqual(
      decision.kind === 'accepted' && decision.events.at(-1),
      retried('plan', 3),
    );
  });
});

describe('decide: a failing check on the open pull request sends the batch back (ADR 0219)', () => {
  const ale = (maxRounds = 2) => ({
    ...context,
    recipes: fakeRecipes({
      ale: fakeRecipe({
        steps: ['plan', OPEN],
        actions: { [OPEN]: 'openPullRequest' },
        routes: { [OPEN]: { pull_request: 'plan' } },
        maxRounds,
        pullRequests: [],
      }),
      bare: fakeRecipe({
        steps: ['plan', OPEN],
        actions: { [OPEN]: 'openPullRequest' },
        pullRequests: [],
      }),
    }),
  });
  const fix = (head = firstHead) =>
    ({
      kind: 'fix_pull_request',
      batchId: 'b1',
      pullRequest: fixPullRequest,
      head,
      cause: { kind: 'checks' },
    }) as const;
  const failedOnTap = [...openedOnTap(), checksFinished('b1', firstHead)];
  const route = (head = firstHead) =>
    ({ from: OPEN, why: 'pull_request', pullRequest: fixPullRequest, head }) as const;

  it('schedules the route goto with the pull request and the head it failed on', () => {
    assert.deepStrictEqual(decide(fold(failedOnTap), fix(), ale()), {
      kind: 'accepted',
      events: [next('plan', 2, { route: route() })],
    });
  });

  it('refuses a second command once the batch went back', () => {
    const decided = decide(fold(failedOnTap), fix(), ale());
    assert.equal(decided.kind, 'accepted');
    const sent = decided.kind === 'accepted' ? decided.events : [];
    assert.equal(decide(fold([...failedOnTap, ...sent]), fix(), ale()).kind, 'refused');
  });

  it('refuses a head whose checks passed, a re-run that turned green, and a pending one', () => {
    const green = { ...failedCheck, conclusion: 'success' } as const;
    for (const events of [
      [...openedOnTap(), checksFinished('b1', firstHead, [passedCheck])],
      [...failedOnTap, checksFinished('b1', firstHead, [green, passedCheck])],
      [...failedOnTap, checksPending('b1', firstHead)],
    ]) {
      assert.equal(decide(fold(events), fix(), ale()).kind, 'refused');
    }
  });

  it("refuses a head that is not the batch's push: a person pushed it", () => {
    const events = [...openedOnTap(), checksFinished('b1', secondHead)];
    assert.equal(decide(fold(events), fix(secondHead), ale()).kind, 'refused');
  });

  it('refuses a recipe without onPullRequestFail', () => {
    const events = [...openedOnTap('b1', 'bare'), checksFinished('b1', firstHead)];
    assert.equal(decide(fold(events), fix(), ale()).kind, 'refused');
  });

  it('refuses a pull request that ended, and an order a person paused', () => {
    const ended = eventBuilders['pull_request.ended']({
      batchId: 'b1',
      pullRequest: fixPullRequest,
      state: 'merged',
    });
    const paused = eventBuilders['order.paused']({
      order: { issue: 100 },
      by: 'ada',
      via: 'terminal',
    });
    for (const event of [ended, paused]) {
      assert.equal(decide(fold([...failedOnTap, event]), fix(), ale()).kind, 'refused');
    }
  });

  it('refuses while the whole Brewery is paused', () => {
    const all = eventBuilders['order.paused']({ by: 'ada', via: 'terminal' });
    assert.deepStrictEqual(decide(fold([...failedOnTap, all]), fix(), ale()), {
      kind: 'refused',
      reason: 'batch b1 is paused: its pull request goes back once it is continued',
    });
  });

  const secondFailed = [
    ...failedOnTap,
    ...fixRound('b1', firstHead, secondHead),
    checksFinished('b1', secondHead),
  ];

  it("sends the next round back from the new head, the round's push", () => {
    assert.equal(decide(fold(secondFailed), fix(firstHead), ale()).kind, 'refused');
    assert.deepStrictEqual(decide(fold(secondFailed), fix(secondHead), ale()), {
      kind: 'accepted',
      events: [next('plan', 3, { route: route(secondHead) })],
    });
  });

  const stuckOnChecks: StuckReason = {
    kind: 'pull_request_failed',
    stepId: OPEN,
    pullRequest: fixPullRequest,
    head: secondHead,
    rounds: 1,
    failed: [{ name: failedCheck.name, conclusion: 'failure', url: failedCheck.url }],
    more: 0,
  };

  it('makes the batch Stuck with the failed checks once the rounds are used', () => {
    assert.deepStrictEqual(decide(fold(secondFailed), fix(secondHead), ale(1)), {
      kind: 'accepted',
      events: [stuckOn(stuckOnChecks, withoutAnswer)],
    });
  });

  it('names the first five failed checks and counts the rest', () => {
    const checks = Array.from({ length: 7 }, (_, i) => ({ ...failedCheck, name: `check ${i}` }));
    const events = [...secondFailed, checksFinished('b1', secondHead, checks)];
    const decided = decide(fold(events), fix(secondHead), ale(1));
    const [first] = decided.kind === 'accepted' ? decided.events : [];
    const reason = first?.type === 'batch.stuck' ? first.reason : undefined;
    assert.deepStrictEqual(
      reason?.kind === 'pull_request_failed'
        ? [reason.failed.map(({ name }) => name), reason.more]
        : decided,
      [['check 0', 'check 1', 'check 2', 'check 3', 'check 4'], 2],
    );
  });

  it('offers retry, skip, recipe, rewind and cancel', () => {
    assert.deepStrictEqual(stuckOptions(stuckOnChecks), [...withoutAnswer]);
  });

  const stuckEvents: Event[] = [...secondFailed, stuckOn(stuckOnChecks, withoutAnswer)];

  it('retries along the route once more, a round past its rounds', () => {
    const retry = { kind: 'retry', batchId: 'b1', ...by } as const;
    assert.deepStrictEqual(decide(fold(stuckEvents), retry, ale(1)), {
      kind: 'accepted',
      events: [resumed('retry'), next('plan', 3, { route: route(secondHead) })],
    });
  });

  it('skips the action step: the batch goes on tap with its pull request as it is', () => {
    const skip = { kind: 'skip', batchId: 'b1', ...by } as const;
    assert.deepStrictEqual(decide(fold(stuckEvents), skip, ale(1)), {
      kind: 'accepted',
      events: [resumed('skip'), onTapWith([fixPullRequest])],
    });
  });

  it('cancels', () => {
    const cancel = { kind: 'cancel', batchId: 'b1', ...by } as const;
    assert.deepStrictEqual(decide(fold(stuckEvents), cancel, ale(1)), {
      kind: 'accepted',
      events: [
        eventBuilders['batch.cancelled']({ at: '2026-10-15T12:00:00.000Z', batchId: 'b1', ...by }),
      ],
    });
  });

  it("refuses the same head again once a person's skip left it as it is", () => {
    const skip = { kind: 'skip', batchId: 'b1', ...by } as const;
    const skipped = decide(fold(stuckEvents), skip, ale(1));
    assert.equal(skipped.kind, 'accepted');
    const events = skipped.kind === 'accepted' ? skipped.events : [];
    assert.deepStrictEqual(decide(fold([...stuckEvents, ...events]), fix(secondHead), ale(1)), {
      kind: 'refused',
      reason: `pull request ${fixPullRequest} of batch b1 has no failed checks on ${secondHead}, the head of the batch's latest push`,
    });
  });

  it("makes the batch Stuck on its pull request when its route's step was skipped by its when", () => {
    const skipper = {
      ...context,
      recipes: fakeRecipes({
        ale: fakeRecipe({
          steps: ['gauge', 'plan', OPEN],
          actions: { [OPEN]: 'openPullRequest' },
          routes: { [OPEN]: { pull_request: 'gauge' } },
          pullRequests: [],
        }),
      }),
    };
    const [orderedEvent, chosenEvent, ...rest] = failedOnTap;
    const events: Event[] = [
      orderedEvent as Event,
      chosenEvent as Event,
      eventBuilders['step.skipped']({ batchId: 'b1', stepId: 'gauge', when: 'recipe.testFirst' }),
      ...rest,
    ];
    assert.deepStrictEqual(decide(fold(events), fix(), skipper), {
      kind: 'accepted',
      events: [
        stuckOn(
          {
            kind: 'pull_request_failed',
            stepId: OPEN,
            pullRequest: fixPullRequest,
            head: firstHead,
            rounds: 0,
            failed: [{ name: failedCheck.name, conclusion: 'failure', url: failedCheck.url }],
            more: 0,
          },
          withoutAnswer,
        ),
      ],
    });
  });
});

describe('decide: a failing check on the merged tree sends the batch back (ADR 0226)', () => {
  const ale = (maxRounds = 2) => ({
    ...context,
    recipes: fakeRecipes({
      ale: fakeRecipe({
        steps: ['plan', OPEN],
        actions: { [OPEN]: 'openPullRequest' },
        routes: { [OPEN]: { pull_request: 'plan' } },
        maxRounds,
        pullRequests: [],
      }),
    }),
  });
  const fix = (head = firstHead, tip = baseTip) =>
    ({
      kind: 'fix_pull_request',
      batchId: 'b1',
      pullRequest: fixPullRequest,
      head,
      cause: { kind: 'merged_check', tip },
    }) as const;
  const onHead = (head = firstHead) =>
    ({
      kind: 'fix_pull_request',
      batchId: 'b1',
      pullRequest: fixPullRequest,
      head,
      cause: { kind: 'checks' },
    }) as const;
  const route = (head = firstHead, tip = baseTip) =>
    ({
      from: OPEN,
      why: 'pull_request',
      pullRequest: fixPullRequest,
      head,
      cause: 'merged_check',
      tip,
    }) as const;
  const failedOnTap = [...openedOnTap(), baseChecked('b1', firstHead)];

  it('schedules the route goto with the pull request, the head and the tip it failed at', () => {
    assert.deepStrictEqual(decide(fold(failedOnTap), fix(), ale()), {
      kind: 'accepted',
      events: [next('plan', 2, { route: route() })],
    });
  });

  it('refuses another tip, a check without a head, the checks cause first, and a second command', () => {
    const both = [...failedOnTap, checksFinished('b1', firstHead)];
    assert.equal(decide(fold(failedOnTap), fix(firstHead, 'f'.repeat(40)), ale()).kind, 'refused');
    const headless = [...openedOnTap(), baseChecked('b1', undefined)];
    assert.equal(decide(fold(headless), fix(), ale()).kind, 'refused');
    assert.equal(decide(fold(both), onHead(), ale()).kind, 'refused');
    const decided = decide(fold(failedOnTap), fix(), ale());
    const sent = decided.kind === 'accepted' ? decided.events : [];
    assert.equal(decide(fold([...failedOnTap, ...sent]), fix(), ale()).kind, 'refused');
  });

  const tip2 = 'f'.repeat(40);
  // A round for the head's checks, then the merged tree of the new head fails: rounds are shared.
  const secondFailed = [
    ...openedOnTap(),
    checksFinished('b1', firstHead),
    ...fixRound('b1', firstHead, secondHead),
    baseChecked('b1', secondHead, tip2),
  ];
  const stuckOnMerged: StuckReason = {
    kind: 'pull_request_failed',
    stepId: OPEN,
    pullRequest: fixPullRequest,
    head: secondHead,
    rounds: 1,
    failed: [],
    more: 0,
    cause: {
      kind: 'merged_check',
      branch: 'main',
      tip: tip2,
      check: 'the check "test" (npm test)',
    },
  };

  it('makes the batch Stuck with the merged-tree check once the rounds the head checks shared are used', () => {
    assert.deepStrictEqual(decide(fold(secondFailed), fix(secondHead, tip2), ale(1)), {
      kind: 'accepted',
      events: [stuckOn(stuckOnMerged, withoutAnswer)],
    });
  });

  const stuckEvents: Event[] = [...secondFailed, stuckOn(stuckOnMerged, withoutAnswer)];

  it('retries along the route with the same cause', () => {
    const retry = { kind: 'retry', batchId: 'b1', ...by } as const;
    assert.deepStrictEqual(decide(fold(stuckEvents), retry, ale(1)), {
      kind: 'accepted',
      events: [resumed('retry'), next('plan', 3, { route: route(secondHead, tip2) })],
    });
  });

  it('skips to on tap and settles the head for every cause; cancels', () => {
    const skip = { kind: 'skip', batchId: 'b1', ...by } as const;
    const skipped = decide(fold(stuckEvents), skip, ale(1));
    assert.deepStrictEqual(skipped, {
      kind: 'accepted',
      events: [resumed('skip'), onTapWith([fixPullRequest])],
    });
    const events = skipped.kind === 'accepted' ? skipped.events : [];
    const after = [...stuckEvents, ...events, checksFinished('b1', secondHead)];
    assert.equal(decide(fold(after), fix(secondHead, tip2), ale(3)).kind, 'refused');
    assert.equal(decide(fold(after), onHead(secondHead), ale(3)).kind, 'refused');
    const cancel = { kind: 'cancel', batchId: 'b1', ...by } as const;
    assert.deepStrictEqual(decide(fold(stuckEvents), cancel, ale(1)), {
      kind: 'accepted',
      events: [
        eventBuilders['batch.cancelled']({ at: '2026-10-15T12:00:00.000Z', batchId: 'b1', ...by }),
      ],
    });
  });
});

describe('decide: a conflict with the moved base sends the batch back (ADR 0244)', () => {
  const ale = (maxRounds = 2) => ({
    ...context,
    recipes: fakeRecipes({
      ale: fakeRecipe({
        steps: ['plan', OPEN],
        actions: { [OPEN]: 'openPullRequest' },
        routes: { [OPEN]: { pull_request: 'plan' } },
        maxRounds,
        pullRequests: [],
      }),
    }),
  });
  const files = ['src/a.ts', 'logo.png'];
  const conflicted = (head: string, tip = baseTip) =>
    baseChecked('b1', head, tip, { conflicts: files });
  const fix = (head = firstHead, tip = baseTip) =>
    ({
      kind: 'fix_pull_request',
      batchId: 'b1',
      pullRequest: fixPullRequest,
      head,
      cause: { kind: 'conflict', tip },
    }) as const;
  const route = (head = firstHead, tip = baseTip) =>
    ({
      from: OPEN,
      why: 'pull_request',
      pullRequest: fixPullRequest,
      head,
      cause: 'conflict',
      tip,
    }) as const;
  const onTap = [...openedOnTap(), conflicted(firstHead)];

  it('schedules the route goto with the conflict and its tip, and refuses a second command or another cause', () => {
    const decided = decide(fold(onTap), fix(), ale());
    assert.deepStrictEqual(decided, {
      kind: 'accepted',
      events: [next('plan', 2, { route: route() })],
    });
    const sent = decided.kind === 'accepted' ? decided.events : [];
    assert.equal(decide(fold([...onTap, ...sent]), fix(), ale()).kind, 'refused');
    assert.equal(decide(fold(onTap), fix(firstHead, 'f'.repeat(40)), ale()).kind, 'refused');
    const merged = { ...fix(), cause: { kind: 'merged_check', tip: baseTip } } as const;
    assert.equal(decide(fold(onTap), merged, ale()).kind, 'refused');
  });

  const tip2 = 'f'.repeat(40);
  const second = [
    ...onTap,
    ...fixRound('b1', firstHead, secondHead, 2, fixPullRequest, baseTip),
    conflicted(secondHead, tip2),
  ];
  const stuck: StuckReason = {
    kind: 'pull_request_failed',
    stepId: OPEN,
    pullRequest: fixPullRequest,
    head: secondHead,
    rounds: 1,
    failed: [],
    more: 0,
    cause: { kind: 'conflict', branch: 'main', tip: tip2, files },
  };

  it('makes the batch Stuck naming the files once its rounds are used, and retry sends it back with the cause', () => {
    const stuckEvent = stuckOn(stuck, withoutAnswer);
    assert.deepStrictEqual(decide(fold(second), fix(secondHead, tip2), ale(1)), {
      kind: 'accepted',
      events: [stuckEvent],
    });
    const retry = { kind: 'retry', batchId: 'b1', ...by } as const;
    assert.deepStrictEqual(decide(fold([...second, stuckEvent]), retry, ale(1)), {
      kind: 'accepted',
      events: [resumed('retry'), next('plan', 3, { route: route(secondHead, tip2) })],
    });
  });
});

describe('decide: a plan step planned again from review counts each round (ADR 0289, #731)', () => {
  // The planner writes a plan and has two attempts.
  const loaded = loadRecipes({
    recipes: [
      { path: 'recipes/mash.jsonc', text: recipeText('mash', [brewerStep('plan', 'planner')]) },
    ],
    brewers: [
      {
        path: 'brewers/planner.md',
        text: brewerText('planner', { output: { doc: 'plan.md', schema: 'plan' } }),
      },
    ],
  });
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  const plan = {
    status: 'done',
    summary: 'Planned',
    assumptions: ['One sub-order is enough.'],
    subOrders: [
      {
        id: 'one',
        title: 'One',
        repo: 'acme/api',
        size: { lines: 10, mechanism: 'a flag' },
        doneWhen: ['a test passes'],
        touches: [{ path: 'src' }],
        recipe: 'nip',
        why: 'small',
        ready: true,
      },
    ],
  };
  const planned = (attempt: number): Event[] => [
    scheduled('plan', attempt),
    started('plan', attempt),
    finishedAtNoon('plan', attempt, { kind: 'succeeded', output: plan }),
    stuckOn({ kind: 'plan_review', stepId: 'plan', attempt }, ['retry', 'recipe', 'cancel']),
    resumed('retry'),
  ];

  it('a plan step that failed once after a successful plan waits for a retry, not attempts_exhausted', () => {
    // Plan, retry, plan, retry: the third plan's first attempt fails.
    const events = [
      ordered,
      chosen('mash'),
      ...planned(1),
      ...planned(2),
      scheduled('plan', 3),
      started('plan', 3),
    ];
    const ending = { kind: 'failed', retryable: true, reason: 'the plan is invalid' } as const;
    const decision = decide(
      fold(events),
      { kind: 'finish', batchId: 'b1', stepId: 'plan', attempt: 3, ending },
      { ...context, recipes: loaded.recipes },
    );
    assert.deepStrictEqual(
      decision.kind === 'accepted' && decision.events.at(-1),
      scheduled('plan', 4, '2026-10-15T12:30:00.000Z', { retry: true }),
    );
  });
});

describe('decide: approve signs off a plan (ADR 0281, #588)', () => {
  const mashRecipe = fakeRecipe({ steps: ['plan'], pullRequests: [] });
  const mash = { ...context, recipes: fakeRecipes({ mash: mashRecipe }) };
  const subOrder = {
    id: 'one',
    title: 'One',
    repo: 'acme/api',
    size: { lines: 10, mechanism: 'a flag' },
    doneWhen: ['a test passes'],
    touches: [{ path: 'src' }],
    recipe: 'nip',
    why: 'small',
    ready: true,
  };
  const first = { status: 'done', summary: 'Planned', assumptions: [], subOrders: [subOrder] };
  const second = { ...first, summary: 'Planned again', subOrders: [{ ...subOrder, id: 'two' }] };
  /** The plan's digest: of the recorded out doc's JSON, as the comments' digests are. */
  const digestOf = (output: unknown): string =>
    createHash('sha256').update(JSON.stringify(output)).digest('hex').slice(0, 16);
  const planned = (attempt: number, output: unknown) =>
    finishedAtNoon('plan', attempt, { kind: 'succeeded', output: output as null });
  const options = ['approve', 'lauter', 'retry', 'recipe', 'cancel'] as const;
  const review = (attempt: number): Event =>
    stuckOn({ kind: 'plan_review', stepId: 'plan', attempt }, options);
  /** Batch b1 of `mash`, its plan #2 waiting Stuck for its review. */
  const waiting = (): Event[] => [...brewing('plan', 2, 'mash'), planned(2, first), review(2)];
  const approved = (attempt: number, output: unknown, stepId = 'plan') =>
    eventBuilders['batch.approved']({
      batchId: 'b1',
      stepId,
      attempt,
      plan: digestOf(output),
      ...by,
      at: atNow,
    });
  const onTapped = onTapWith([]);
  const approve = { kind: 'approve', batchId: 'b1', ...by } as const;
  /** `waiting()`, retried: plan #3 wrote `second` and waits Stuck for its review. */
  const retried = (): Event[] => [
    ...waiting(),
    resumed('retry'),
    scheduled('plan', 3),
    started('plan', 3),
  ];

  it('offers approve first for a plan to review (#588)', () => {
    assert.deepStrictEqual(stuckOptions({ kind: 'plan_review', stepId: 'plan', attempt: 1 }), [
      'approve',
      'lauter',
      'retry',
      'recipe',
      'cancel',
    ]);
  });

  it("records who approved the plan its review names, from where, when and the plan's digest, then puts the batch on tap (#588)", () => {
    assert.deepStrictEqual(decide(fold(waiting()), approve, mash), {
      kind: 'accepted',
      events: [approved(2, first), onTapped],
    });
  });

  it('keeps the approval on the batch, on tap with no pull request (#588)', () => {
    const batch = fold([...waiting(), approved(2, first), onTapped]).batches.get('b1');
    assert.deepStrictEqual(batch?.lane, { kind: 'on_tap', pullRequests: [] });
    assert.deepStrictEqual(batch?.approval, {
      stepId: 'plan',
      attempt: 2,
      plan: digestOf(first),
      ...by,
      at: atNow,
    });
  });

  it('refuses an approve of a batch in another lane, naming the lane (#588)', () => {
    const named = otherLanes('stuck');
    assert.equal(named.length, 5);
    for (const [lane, events] of named) {
      refuses(events, approve, new RegExp(`^batch b1 is ${lane}; approve needs it stuck$`));
    }
  });

  it('refuses an approve of a batch Stuck for another reason, naming it (#588)', () => {
    refuses(stuck(), approve, /^batch b1 is stuck on needs input, not on a plan to review$/);
  });

  it('waits for a new approve after a retry that plans again (#588)', () => {
    const finish = {
      kind: 'finish',
      batchId: 'b1',
      stepId: 'plan',
      attempt: 3,
      ending: { kind: 'succeeded', output: second },
    } as const;
    const decision = decide(fold(retried()), finish, mash);
    assert.deepStrictEqual(decision.kind === 'accepted' && decision.events.at(-1), review(3));
    const again = [...retried(), planned(3, second), review(3)];
    assert.deepStrictEqual(decide(fold(again), approve, mash), {
      kind: 'accepted',
      events: [approved(3, second), onTapped],
    });
  });

  it('refuses a recorded approval of an attempt other than the one its review names (#588)', () => {
    const again = [...retried(), planned(3, second), review(3)];
    assert.deepStrictEqual(check(fold(again), approved(2, first)), {
      kind: 'refused',
      reason: 'batch b1 waits for a review of the plan of plan #3, not of plan #2',
    });
  });

  it('refuses a recorded approval of a step other than the one its review names (#588)', () => {
    const other = approved(2, first, 'notes');
    assert.deepStrictEqual(check(fold(waiting()), other), {
      kind: 'refused',
      reason: 'batch b1 waits for a review of the plan of plan #2, not of notes #2',
    });
  });

  it("refuses a recorded approval whose digest is not its plan's (#588)", () => {
    assert.deepStrictEqual(check(fold(waiting()), approved(2, second)), {
      kind: 'refused',
      reason: `the plan of plan #2 of batch b1 is ${digestOf(first)}, not ${digestOf(second)}`,
    });
  });

  it('refuses a recorded approval of a batch Stuck for another reason (#588)', () => {
    assert.deepStrictEqual(check(fold(stuck()), approved(1, first)), {
      kind: 'refused',
      reason: 'batch b1 is stuck on needs input, not on a plan to review',
    });
  });

  it('refuses a recorded approval of a batch that is not Stuck (#588)', () => {
    assert.deepStrictEqual(check(fold(brewing()), approved(1, first)), {
      kind: 'refused',
      reason: 'batch b1 is brewing; batch.approved needs it stuck',
    });
  });

  it('refuses an approve of a plan review whose attempt recorded no plan, naming it (#588)', () => {
    const unrecorded = [...brewing('plan', 2, 'mash'), review(1)];
    refuses(unrecorded, approve, /^the plan of plan #1 of batch b1 is not recorded$/);
  });

  it('refuses an approve of a plan review whose attempt never finished: regression test (#588)', () => {
    // Plan #2 started and was abandoned when the batch got stuck; plan #1 failed.
    const unfinished = [...brewing('plan', 2, 'mash'), review(2)];
    refuses(unfinished, approve, /^the plan of plan #2 of batch b1 is not recorded$/);
  });

  it('refuses a recorded approval of a plan review whose attempt recorded no plan: regression test (#588)', () => {
    const unrecorded = [...brewing('plan', 2, 'mash'), review(1)];
    assert.deepStrictEqual(check(fold(unrecorded), approved(1, first)), {
      kind: 'refused',
      reason: `the plan of plan #1 of batch b1 is not recorded, not ${digestOf(first)}`,
    });
  });

  it('approves a batch recorded Stuck for a review of its plan before approve was offered (#588)', () => {
    const recorded = [
      ...brewing('plan', 2, 'mash'),
      planned(2, first),
      stuckOn({ kind: 'plan_review', stepId: 'plan', attempt: 2 }, ['retry', 'recipe', 'cancel']),
    ];
    assert.deepStrictEqual(decide(fold(recorded), approve, mash), {
      kind: 'accepted',
      events: [approved(2, first), onTapped],
    });
  });

  it('replays a batch recorded Stuck for a review of its plan before approve, as it was: regression test (#588)', () => {
    const reason = { kind: 'plan_review', stepId: 'plan', attempt: 2 } as const;
    const recorded = [
      ...brewing('plan', 2, 'mash'),
      planned(2, first),
      stuckOn(reason, ['retry', 'recipe', 'cancel']),
    ];
    assert.deepStrictEqual(fold(recorded).batches.get('b1')?.lane, {
      kind: 'stuck',
      reason,
      options: ['retry', 'recipe', 'cancel'],
      remindAt: inTwoDays,
    });
  });

  it('cancels a batch that waits for a review of its plan: regression test (#588)', () => {
    accepts(waiting(), { kind: 'cancel', batchId: 'b1', ...by }, [
      eventBuilders['batch.cancelled']({ at: '2026-10-15T12:00:00.000Z', batchId: 'b1', ...by }),
    ]);
  });

  it('moves a batch that waits for a review of its plan to another recipe: regression test (#588)', () => {
    const recipes = fakeRecipes({ mash: mashRecipe, nip: fakeRecipe({ steps: ['patch'] }) });
    const decision = decide(
      fold(waiting()),
      { kind: 'recipe', batchId: 'b1', ...by, recipe: 'nip', reason: 'build it' },
      { ...context, recipes },
    );
    const events = decision.kind === 'accepted' ? decision.events : [];
    assert.ok(
      events.some((event) => event.type === 'batch.resumed' && event.action === 'recipe'),
      JSON.stringify(decision),
    );
  });
});

describe('decide: lauter corrects a plan in a session at gate 1 (ADR 0286, #589)', () => {
  // mash with its lauter step, which only a person's lauter schedules.
  const mashRecipe = fakeRecipe({
    steps: ['plan', 'fix'],
    pullRequests: [],
    interactive: ['fix'],
    chosen: { lauter: 'fix' },
  });
  const mash = { ...context, recipes: fakeRecipes({ mash: mashRecipe }) };
  const subOrder = {
    id: 'one',
    title: 'One',
    repo: 'acme/api',
    size: { lines: 10, mechanism: 'a flag' },
    doneWhen: ['a test passes'],
    touches: [{ path: 'src' }],
    recipe: 'nip',
    why: 'small',
    ready: true,
  };
  const plan = { status: 'done', summary: 'Planned', assumptions: [], subOrders: [subOrder] };
  const done = (output: unknown) => ({ kind: 'succeeded', output: output as null }) as const;
  const review = (stepId: string, attempt: number): Event =>
    stuckOn({ kind: 'plan_review', stepId, attempt }, [
      'approve',
      'lauter',
      'retry',
      'recipe',
      'cancel',
    ]);
  /** Batch b1 of `mash`, its plan #1 waiting Stuck for its review. */
  const waiting = (): Event[] => [
    ...brewing('plan', 1, 'mash'),
    finishedAtNoon('plan', 1, done(plan)),
    review('plan', 1),
  ];
  const lauter = { kind: 'lauter', batchId: 'b1', ...by } as const;

  it('offers lauter after approve for a plan to review (#589)', () => {
    assert.deepStrictEqual(stuckOptions({ kind: 'plan_review', stepId: 'plan', attempt: 1 }), [
      'approve',
      'lauter',
      'retry',
      'recipe',
      'cancel',
    ]);
  });

  it("records the person's lauter and schedules the step it chooses, as a fresh attempt (#589)", () => {
    assert.deepStrictEqual(decide(fold(waiting()), lauter, mash), {
      kind: 'accepted',
      events: [resumed('lauter'), next('fix', 1)],
    });
  });

  it('schedules the next attempt of the chosen step after an earlier session, not a retry (#589)', () => {
    const again = [
      ...waiting().slice(0, -1),
      resumed('lauter'),
      next('fix', 1),
      started('fix', 1),
      finishedAtNoon('fix', 1, done(plan)),
      review('fix', 1),
    ] satisfies Event[];
    assert.deepStrictEqual(decide(fold(again), lauter, mash), {
      kind: 'accepted',
      events: [resumed('lauter'), next('fix', 2)],
    });
  });

  it('refuses a lauter of a batch in another lane, naming the lane (#589)', () => {
    const named = otherLanes('stuck');
    assert.equal(named.length, 5);
    for (const [lane, events] of named) {
      refuses(events, lauter, new RegExp(`^batch b1 is ${lane}; lauter needs it stuck$`));
    }
  });

  it('refuses a lauter of a batch Stuck for another reason, naming it (#589)', () => {
    refuses(stuck(), lauter, /^batch b1 is stuck on needs input, not on a plan to review$/);
  });

  it('refuses a lauter when the recipe has no step a lauter chooses (#589)', () => {
    const plain = fakeRecipe({ steps: ['plan'], pullRequests: [] });
    const decision = decide(fold(waiting()), lauter, {
      ...context,
      recipes: fakeRecipes({ mash: plain }),
    });
    assert.deepStrictEqual(decision, {
      kind: 'refused',
      reason: 'the recipe mash of batch b1 has no step a lauter chooses',
    });
  });

  it('waits for a review of the plan of the session, naming its attempt (#589)', () => {
    const session = [
      ...waiting(),
      resumed('lauter'),
      next('fix', 1),
      started('fix', 1),
    ] satisfies Event[];
    const finish = {
      kind: 'finish',
      batchId: 'b1',
      stepId: 'fix',
      attempt: 1,
      ending: done(plan),
    } as const;
    const decision = decide(fold(session), finish, mash);
    assert.deepStrictEqual(
      decision.kind === 'accepted' && decision.events.at(-1),
      review('fix', 1),
    );
  });

  it('plans again in the plan step on a retry after a lauter, not in another session (#589)', () => {
    const corrected = [
      ...waiting(),
      resumed('lauter'),
      next('fix', 1),
      started('fix', 1),
      finishedAtNoon('fix', 1, done(plan)),
      review('fix', 1),
    ] satisfies Event[];
    assert.deepStrictEqual(decide(fold(corrected), { kind: 'retry', batchId: 'b1', ...by }, mash), {
      kind: 'accepted',
      events: [resumed('retry'), next('plan', 2)],
    });
  });

  it('accepts a lauter of a batch recorded Stuck for its review before lauter was offered (#589)', () => {
    const recorded = [
      ...waiting().slice(0, -1),
      stuckOn({ kind: 'plan_review', stepId: 'plan', attempt: 1 }, [
        'approve',
        'retry',
        'recipe',
        'cancel',
      ]),
    ];
    assert.deepStrictEqual(decide(fold(recorded), lauter, mash), {
      kind: 'accepted',
      events: [resumed('lauter'), next('fix', 1)],
    });
  });

  it('refuses a recorded lauter of a batch Stuck for another reason: regression test (#589)', () => {
    assert.deepStrictEqual(check(fold(stuck()), resumed('lauter')), {
      kind: 'refused',
      reason: 'batch b1 is stuck on needs input, not on a plan to review',
    });
  });

  it('refuses a retry after a lauter when no step but the chosen one planned: regression test (#589)', () => {
    const onlySession = [
      ordered,
      chosen('mash'),
      next('fix', 1),
      started('fix', 1),
      finishedAtNoon('fix', 1, done(plan)),
      review('fix', 1),
    ] satisfies Event[];
    assert.deepStrictEqual(
      decide(fold(onlySession), { kind: 'retry', batchId: 'b1', ...by }, mash),
      { kind: 'refused', reason: 'batch b1 has no plan to plan again' },
    );
  });

  it("gives the lauter's chooser to the attempt it schedules alone: regression test (#589)", () => {
    const after = [
      ...waiting(),
      resumed('lauter'),
      next('fix', 1),
      started('fix', 1),
      finishedAtNoon('fix', 1, done(plan)),
      review('fix', 1),
      resumed('retry'),
      next('plan', 2),
    ] satisfies Event[];
    const batch = fold(after).batches.get('b1');
    assert.deepStrictEqual(batch?.steps.get('fix')?.attempts.get(1)?.chosen, {
      option: 'lauter',
      ...by,
    });
    assert.equal(batch?.steps.get('plan')?.attempts.get(2)?.chosen, undefined);
    assert.equal(batch?.choosing, undefined);
  });
});

describe('rack (ADR 0383)', () => {
  const rack: Context = {
    ...context,
    recipes: fakeRecipes({
      rack: fakeRecipe({
        steps: ['approval', 'archive'],
        actions: { approval: 'gate', archive: 'archive' },
        pullRequests: [],
      }),
    }),
  };
  const gateEnded = {
    kind: 'finish',
    batchId: 'b1',
    stepId: 'approval',
    attempt: 1,
    ending: { kind: 'succeeded', output: {} },
  } as const;
  const passed = finishedNow('approval', 1, { kind: 'succeeded', output: {} });
  const review: StuckReason = { kind: 'plan_review', stepId: 'approval', attempt: 1 };

  it('a rack batch waits for approval before its first step', () => {
    const waiting = decide(fold(brewing('approval', 1, 'rack')), gateEnded, rack);
    assert.deepStrictEqual(waiting, {
      kind: 'accepted',
      events: [passed, stuckOn(review, ['approve', 'lauter', 'retry', 'recipe', 'cancel'])],
    });
    const log = [
      ...brewing('approval', 1, 'rack'),
      ...(waiting.kind === 'accepted' ? waiting.events : []),
    ];
    assert.deepStrictEqual(decide(fold(log), { kind: 'approve', batchId: 'b1', ...by }, rack), {
      kind: 'accepted',
      events: [
        eventBuilders['batch.approved']({
          batchId: 'b1',
          stepId: 'approval',
          attempt: 1,
          plan: createHash('sha256').update('{}').digest('hex').slice(0, 16),
          ...by,
          at: atNow,
        }),
        next('archive'),
      ],
    });
  });
});

describe('decide answer: the open findings of a findings stop (ADR 0469)', () => {
  const here: Context = {
    ...context,
    recipes: fakeRecipes({
      stout: fakeRecipe({
        steps: ['implement', 'taste', 'tidy'],
        routes: { taste: { findings: 'implement' } },
        maxRounds: 1,
        pullRequests: [pullRequest],
      }),
    }),
  };
  const route = { from: 'taste', why: 'findings' } as const;
  const reason = findingsStopReason();
  /** The batch Stuck after its one round back: the Taster's two findings are open. */
  const stopped = findingsStopEvents({ at: atNow });
  const answerFindings = (
    fix: number[],
    ignore: number[],
    more: { note?: string } = {},
  ): Command => ({
    kind: 'answer',
    batchId: 'b1',
    answers: [],
    findings: { fix, ignore },
    ...more,
    ...by,
  });
  /** What `command` brings about on the Stuck batch: its events, and the batch after them. */
  const answered = (command: Command) => {
    const decision = decide(fold(stopped), command, here);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    const events = decision.kind === 'accepted' ? decision.events : [];
    return { events, lane: fold([...stopped, ...events]).batches.get('b1')?.lane.kind };
  };

  it('offers answer first for a findings stop with open findings, and the rest as any stop does', () => {
    assert.deepStrictEqual(stuckOptions(reason), [...all]);
  });

  it('offers no answer for a findings stop with no finding recorded: regression test', () => {
    const none: StuckReason = { ...reason, roundsOut: { rounds: 1, open: [], more: 0 } };
    assert.deepStrictEqual(stuckOptions(none), [...withoutAnswer]);
  });

  it('offers no answer for a findings blocker without rounds: regression test', () => {
    const { roundsOut: _, ...without } = reason;
    assert.deepStrictEqual(stuckOptions(without), [...withoutAnswer]);
  });

  it('sends the batch back along the findings route for fix, though the route used its rounds', () => {
    const { events, lane } = answered(answerFindings([1], [2]));
    assert.deepStrictEqual(
      events.filter((event) => event.type === 'step.scheduled'),
      [next('implement', 3, { route })],
    );
    assert.equal(lane, 'brewing');
  });

  it('sends the batch back with every finding marked fix and the ignore list left out', () => {
    const { events, lane } = answered(answerFindings([1, 2], []));
    assert.deepStrictEqual(
      events.filter((event) => event.type === 'step.scheduled'),
      [next('implement', 3, { route })],
    );
    assert.equal(lane, 'brewing');
  });

  it('goes on to the next step once every finding is ignored, as a skip does', () => {
    const { events, lane } = answered(answerFindings([], [1, 2]));
    assert.deepStrictEqual(
      events.filter((event) => event.type === 'step.scheduled'),
      [next('tidy')],
    );
    assert.equal(lane, 'brewing');
  });

  /** Asserts the Stuck batch refuses `command` with a reason `reasonText` matches. */
  const refusedWith = (command: Command, reasonText: RegExp): void => {
    const decision = decide(fold(stopped), command, here);
    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
    assert.match(decision.kind === 'refused' ? decision.reason : '', reasonText);
  };

  it('refuses a finding that is in neither list, naming it and the line to type', () => {
    refusedWith(answerFindings([1], []), /finding 2\b[\s\S]*foedrum answer \S+ fix/);
  });

  it('refuses two empty lists: every open finding is missing', () => {
    refusedWith(answerFindings([], []), /finding 1\b[\s\S]*foedrum answer \S+ fix/);
  });

  it('refuses a finding in both lists, naming it and the line to type', () => {
    refusedWith(answerFindings([1, 2], [2]), /finding 2\b[\s\S]*foedrum answer \S+ fix/);
  });

  it('refuses a number given twice in one list, naming it and the line to type', () => {
    refusedWith(answerFindings([1, 1], [2]), /finding 1\b[\s\S]*foedrum answer \S+ fix/);
  });

  it('refuses a number that is no open finding, naming it and the line to type', () => {
    refusedWith(answerFindings([1, 3], [2]), /finding 3\b[\s\S]*foedrum answer \S+ fix/);
    refusedWith(answerFindings([1], [2, 0]), /finding 0\b[\s\S]*foedrum answer \S+ fix/);
  });

  it('refuses a blank note', () => {
    refusedWith(answerFindings([1], [2], { note: '  ' }), /note/);
  });

  it('still refuses an answer to a question no findings stop asked: regression test', () => {
    const command: Command = {
      kind: 'answer',
      batchId: 'b1',
      answers: [{ q: 'Keep it?', answer: 'yes' }],
      ...by,
    };
    refusedWith(command, /is not waiting for answers/);
  });
});

describe("check_slot: a check's deadline from its start (ADR 0526)", () => {
  const recipes = fakeRecipes({
    checked: fakeRecipe({ steps: ['green'], checks: ['green'] }),
    slow: fakeRecipe({ steps: ['green'], checks: ['green'], deadlineMs: 2 * hour }),
  });
  // Scheduled under checked; the batch brews slow since.
  const events: Event[] = [
    eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 1 }, routeBy: inAnHour }),
    recipeChosenBy.label({ batchId: 'b1', recipe: 'checked', reason: 'label' }),
    eventBuilders['step.scheduled']({
      batchId: 'b1',
      stepId: 'green',
      attempt: 1,
      deadlineAt: atNow,
    }),
    recipeChosenBy.label({ batchId: 'b1', recipe: 'slow', reason: 'label' }),
  ];
  const slot = { kind: 'check_slot', batchId: 'b1', stepId: 'green', attempt: 1 } as const;

  it('refuses an attempt that has started', () => {
    const greenStarted = eventBuilders['step.started']({
      at: atNow,
      batchId: 'b1',
      stepId: 'green',
      attempt: 1,
    });
    const decision = decide(fold([...events, greenStarted]), slot, { ...context, recipes });
    assert.deepStrictEqual(decision, {
      kind: 'refused',
      reason: 'attempt green#1 of batch b1 is not waiting to start',
    });
  });

  it('gives the deadline of the recipe the attempt was scheduled under', () => {
    const decision = decide(fold(events), slot, { ...context, recipes });
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    const [event] = decision.kind === 'accepted' ? decision.events : [];
    assert.deepStrictEqual(
      event,
      eventBuilders['step.rescheduled']({
        batchId: 'b1',
        stepId: 'green',
        attempt: 1,
        deadlineAt: inAnHour,
      }),
    );
  });
});
