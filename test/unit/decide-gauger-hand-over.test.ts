// What goes back to the Gauger instead of stopping the batch: the
// findings of a Taster that name a place the Gauger's tests guard keeps, and the attempt of the
// Cellarman that the tests guard refused, once. Played through `decide` on the default deep-brew
// recipe.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { routeOf } from '../../src/brewers/attempt-routes.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { type Batch, fold, roundRouteOf } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import {
  type Event,
  MOST_RECORDED_FINDINGS,
  type ScheduleRoute,
} from '../../src/schemas/events.ts';
import {
  failedBrewerAttempt,
  guardRefusedAttempt,
  guardRefusedOutcome,
  retriedAttempt,
  roundRef,
  scheduledAttempt,
  startedAttempt,
  succeededAttempt,
} from '../helpers/commit-round-events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import {
  checksFinished,
  firstHead,
  fixPullRequest,
  OPEN,
  step as openedStep,
} from '../helpers/open-pull-request.ts';
import { stored } from '../helpers/stored-finding.ts';

const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
const context: Context = {
  now: new Date('2026-10-15T12:00:00.000Z'),
  reminderMs: 48 * 3_600_000,
  routingMs: 3_600_000,
  recipes: loaded.recipes,
};

const BASE = 'a'.repeat(40);
const FIRST = 'c'.repeat(40);
const SECOND = 'd'.repeat(40);
const THIRD = 'e'.repeat(40);

const head: Event[] = [
  eventBuilders['batch.ordered']({
    batchId: 'b1',
    order: { issue: 100 },
    routeBy: '2026-12-31T00:00:00.000Z',
  }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'deep-brew', reason: 'a shared path' }),
];

/** An attempt that ran and succeeded on `tip`, as a step of the batch's path before its end. */
const done = (stepId: string, attempt: number, tip: string, route?: ScheduleRoute): Event[] => [
  scheduledAttempt(stepId, attempt, route),
  startedAttempt(stepId, attempt, tip),
  succeededAttempt(stepId, attempt, tip),
];

/** The attempt of the Cellarman the tests guard refused, scheduled under `route` when it has one. */
const refused = (attempt: number, route?: ScheduleRoute): Event[] => [
  scheduledAttempt('implement', attempt, route),
  startedAttempt('implement', attempt, FIRST),
  guardRefusedAttempt('implement', attempt),
];

/** The batch up to the Cellarman's first attempt, which is running. */
const beforeImplement: Event[] = [
  ...done('gauge', 1, FIRST),
  ...done('red', 1, FIRST),
  ...done('taste-tests', 1, FIRST),
];

const scheduledBy = (events: Event[], command: Command) => {
  const decision = decide(fold([...head, ...events]), command, context);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  return decision.kind === 'accepted'
    ? decision.events.flatMap((event) =>
        event.type === 'step.scheduled'
          ? [{ step: `${event.stepId}#${event.attempt}`, route: event.route, retry: event.retry }]
          : [],
      )
    : [];
};

const found = (file: string, line: number) => ({
  file,
  line,
  severity: 'major' as const,
  why: 'the assertion cannot fail',
  introduced: true,
  confidence: 0.9,
});

describe('the findings of a Taster that name a place the Gauger keeps (ADR 0528)', () => {
  // The final Taster ends blocked with two findings: one in a test, one in code.
  const tasted = (ofGauger?: readonly number[]): Command => ({
    kind: 'finish',
    ...roundRef('taste', 1),
    ending: {
      kind: 'blocked',
      blockerKind: 'findings',
      summary: 'The tests cannot fail',
      findings: [found('test/add.test.mjs', 2), found('src/add.mjs', 7)],
      ...(ofGauger === undefined ? {} : { ofGauger }),
    },
  });
  const tasting: Event[] = [
    ...beforeImplement,
    ...done('implement', 1, SECOND),
    ...done('fine', 1, SECOND),
    ...done('mutants', 1, SECOND),
    scheduledAttempt('taste', 1),
    startedAttempt('taste', 1, SECOND),
  ];

  it("goes back to the Gauger, along the Taster's route, when a finding names a place it keeps", () => {
    assert.deepEqual(scheduledBy(tasting, tasted([0])), [
      { step: 'gauge#2', route: { from: 'taste', why: 'findings' }, retry: undefined },
    ]);
  });

  it('goes back to the Gauger alone when every finding names a place it keeps', () => {
    const command = tasted([0, 1]);
    assert.deepEqual(
      scheduledBy(tasting, command).map(({ step }) => step),
      ['gauge#2'],
    );
  });

  it('goes back to the Cellarman, as before, when no finding names a place the Gauger keeps: regression test', () => {
    assert.deepEqual(scheduledBy(tasting, tasted([])), [
      { step: 'implement#2', route: { from: 'taste', why: 'findings' }, retry: undefined },
    ]);
  });

  it('goes back to the Cellarman, as before, when the end names no finding of the Gauger: regression test', () => {
    assert.deepEqual(scheduledBy(tasting, tasted()), [
      { step: 'implement#2', route: { from: 'taste', why: 'findings' }, retry: undefined },
    ]);
  });
});

describe("the numbers of the Gauger's findings that a Taster's end records (ADR 0528)", () => {
  // More findings than `step.finished` keeps, so the number MOST_RECORDED_FINDINGS names a finding
  // that was cut: it is one past the last kept finding.
  const all = Array.from({ length: MOST_RECORDED_FINDINGS + 1 }, (_, index) =>
    found('test/add.test.mjs', index + 1),
  );
  const tasting: Event[] = [
    ...beforeImplement,
    ...done('implement', 1, SECOND),
    ...done('fine', 1, SECOND),
    ...done('mutants', 1, SECOND),
    scheduledAttempt('taste', 1),
    startedAttempt('taste', 1, SECOND),
  ];
  const recordedBy = (ofGauger: readonly number[]) => {
    const decision = decide(
      fold([...head, ...tasting]),
      {
        kind: 'finish',
        ...roundRef('taste', 1),
        ending: {
          kind: 'blocked',
          blockerKind: 'findings',
          summary: 'The tests cannot fail',
          findings: all,
          ofGauger,
        },
      },
      context,
    );
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    const events = decision.kind === 'accepted' ? decision.events : [];
    return events.flatMap((event) => (event.type === 'step.finished' ? [event.findings] : []));
  };

  it('records the numbers of the kept findings only, not the one past the last kept finding', () => {
    const last = MOST_RECORDED_FINDINGS - 1;
    assert.deepEqual(recordedBy([0, last, MOST_RECORDED_FINDINGS]), [
      { kept: all.slice(0, MOST_RECORDED_FINDINGS).map(stored), more: 1, ofGauger: [0, last] },
    ]);
  });
});

describe('the Cellarman attempt the tests guard refused goes to the Gauger once (ADR 0528)', () => {
  const finished = (attempt: number): Command => ({
    kind: 'finish',
    ...roundRef('implement', attempt),
    ending: guardRefusedOutcome,
  });
  const running = (attempt: number): Event[] => [
    scheduledAttempt('implement', attempt),
    startedAttempt('implement', attempt, FIRST),
  ];

  it('goes to the Gauger, along a failed route from the Cellarman, instead of trying again', () => {
    assert.deepEqual(scheduledBy([...beforeImplement, ...running(1)], finished(1)), [
      { step: 'gauge#2', route: { from: 'implement', why: 'failed' }, retry: undefined },
    ]);
  });

  // The first hand-over above is what makes this one a limit: a second refusal after the Gauger's
  // round ends the batch, the Cellarman having had its two attempts.
  it('stops the batch on a second refusal in the same pass, and schedules no Gauger: regression test', () => {
    const again = [
      ...beforeImplement,
      ...refused(1),
      ...done('gauge', 2, SECOND, { from: 'implement', why: 'failed' }),
      ...done('red', 2, SECOND),
      ...done('taste-tests', 2, SECOND),
      ...running(2),
    ];
    const decision = decide(fold([...head, ...again]), finished(2), context);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    const events = decision.kind === 'accepted' ? decision.events : [];
    assert.deepEqual(
      events.filter((event) => event.type === 'step.scheduled'),
      [],
    );
    const stuck = events.flatMap((event) => (event.type === 'batch.stuck' ? [event.reason] : []));
    assert.deepEqual(
      stuck.map(({ kind }) => kind),
      ['attempts_exhausted'],
    );
    assert.equal(
      stuck[0]?.kind === 'attempts_exhausted' ? stuck[0].stepId : undefined,
      'implement',
    );
  });

  it('tries the Cellarman again, as before, when its attempt failed for another reason: regression test', () => {
    const command: Command = {
      kind: 'finish',
      ...roundRef('implement', 1),
      ending: { kind: 'failed', retryable: true, reason: 'claude crashed' },
    };
    assert.deepEqual(scheduledBy([...beforeImplement, ...running(1)], command), [
      { step: 'implement#2', route: undefined, retry: true },
    ]);
  });
});

describe('a refused attempt of the Finer, whose step has no findings route to the Gauger', () => {
  const upToFine: Event[] = [...beforeImplement, ...done('implement', 1, SECOND)];
  const finished = (attempt: number): Command => ({
    kind: 'finish',
    ...roundRef('fine', attempt),
    ending: guardRefusedOutcome,
  });

  it('tries the Finer again in its step instead of going to the Gauger', () => {
    const running = [...upToFine, scheduledAttempt('fine', 1), startedAttempt('fine', 1, SECOND)];
    assert.deepEqual(scheduledBy(running, finished(1)), [
      { step: 'fine#2', route: undefined, retry: true },
    ]);
  });

  it("stops the batch at the Finer's step once its retry is refused too", () => {
    const again = [
      ...upToFine,
      scheduledAttempt('fine', 1),
      startedAttempt('fine', 1, SECOND),
      guardRefusedAttempt('fine', 1),
      retriedAttempt('fine', 2),
      startedAttempt('fine', 2, SECOND),
    ];
    const decision = decide(fold([...head, ...again]), finished(2), context);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    const events = decision.kind === 'accepted' ? decision.events : [];
    assert.deepEqual(
      events.filter((event) => event.type === 'step.scheduled'),
      [],
    );
    const stuck = events.flatMap((event) => (event.type === 'batch.stuck' ? [event.reason] : []));
    assert.deepEqual(
      stuck.map((reason) =>
        reason.kind === 'attempts_exhausted' ? [reason.kind, reason.stepId] : [reason.kind],
      ),
      [['attempts_exhausted', 'fine']],
    );
  });
});

describe("the Gauger's success goes back along the route of the round it was handed over from (ADR 0528 amended)", () => {
  const recipe = loaded.recipes.find('deep-brew');
  assert.ok(recipe !== undefined);
  const tasteRoute = { from: 'taste', why: 'findings' } as const;
  const tasteReason = 'blocked (findings): Changes asked for';
  const pullRequestRoute = {
    from: OPEN,
    why: 'pull_request',
    pullRequest: fixPullRequest,
    head: firstHead,
  } as const;

  /**
   * The final Taster's attempt that asked for changes: a finding on code, and one on a test the
   * guard keeps that the kept-line reader missed, so its end names no finding of the Gauger.
   */
  const tasteBlocked = (attempt: number): Event[] => [
    scheduledAttempt('taste', attempt),
    startedAttempt('taste', attempt, SECOND),
    eventBuilders['step.finished']({
      at: '2026-10-15T12:00:00.000Z',
      ...roundRef('taste', attempt),
      outcome: { kind: 'failed', retryable: false, reason: tasteReason },
      findings: {
        kept: [found('src/add.mjs', 7), found('test/add.test.mjs', 2)],
        more: 0,
      },
    }),
  ];

  /** One pass of the Cellarman, the Finer, green and Brett, the Cellarman's under `route`. */
  const built = (attempt: number, route?: ScheduleRoute): Event[] => [
    ...done('implement', attempt, SECOND, route),
    ...done('fine', attempt, SECOND),
    ...done('green', attempt, SECOND),
    ...done('mutants', attempt, SECOND),
  ];

  /** The Gauger's round the guard's hand-over sent, running. */
  const gaugerRound = (attempt: number): Event[] => [
    scheduledAttempt('gauge', attempt, { from: 'implement', why: 'failed' }),
    startedAttempt('gauge', attempt, SECOND),
  ];
  const gaugerSucceeds = (attempt: number): Command => ({
    kind: 'finish',
    ...roundRef('gauge', attempt),
    ending: { kind: 'succeeded', output: null },
    tip: THIRD,
  });

  /** What the Gauger's success schedules, and the batch once those events are folded. */
  const afterGauger = (events: Event[], attempt: number) => {
    const before = [...head, ...events];
    const decision = decide(fold(before), gaugerSucceeds(attempt), context);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    const decided = decision.kind === 'accepted' ? decision.events : [];
    const batch = fold([...before, ...decided]).batches.get('b1');
    assert.ok(batch !== undefined);
    const scheduled = decided.flatMap((event) =>
      event.type === 'step.scheduled' ? [`${event.stepId}#${event.attempt}`] : [],
    );
    return { batch, scheduled };
  };
  const routeOfAttempt = (batch: Batch, attempt: number) => {
    const implement = batch.steps.get('implement');
    return implement === undefined ? undefined : roundRouteOf(implement, attempt);
  };
  const inputOf = (batch: Batch, attempt: number) =>
    routeOf(
      batch,
      roundRef('implement', attempt),
      () => undefined,
      () => undefined,
      () => undefined,
      true,
    );

  // The Taster's findings sent the Cellarman's round 2, whose attempt the guard refused; the
  // Gauger's round 2 then updated the test.
  const tasteRefused: Event[] = [
    ...beforeImplement,
    ...built(1),
    ...tasteBlocked(1),
    ...refused(2, tasteRoute),
    ...gaugerRound(2),
  ];

  it("goes back to the Cellarman, not on to the red proof, when the refused round was a Taster's", () => {
    assert.deepEqual(afterGauger(tasteRefused, 2).scheduled, ['implement#3']);
  });

  it("sends the Cellarman back along the Taster's route, which the attempt after the Gauger carries", () => {
    const { batch } = afterGauger(tasteRefused, 2);
    assert.deepEqual(routeOfAttempt(batch, 3), tasteRoute);
  });

  it("gives the Cellarman's attempt after the Gauger the Taster's findings as its route input", () => {
    const { batch } = afterGauger(tasteRefused, 2);
    assert.equal(inputOf(batch, 3)?.text, `Step taste ended: ${tasteReason}`);
  });

  it("counts the refused round and the round after the Gauger as one round of the Taster's route", () => {
    const { batch } = afterGauger(tasteRefused, 2);
    assert.ok(batch.steps.get('implement')?.attempts.has(3), 'the Cellarman has no attempt 3');
    assert.equal(recipe.rounds(batch, 'taste', 'findings'), 1);
  });

  it("leaves the Taster's route a round when the refused round was its second of three", () => {
    const secondRefused: Event[] = [
      ...beforeImplement,
      ...built(1),
      ...tasteBlocked(1),
      ...built(2, tasteRoute),
      ...tasteBlocked(2),
      ...refused(3, tasteRoute),
      ...gaugerRound(2),
    ];
    const { batch, scheduled } = afterGauger(secondRefused, 2);
    assert.deepEqual(scheduled, ['implement#4']);
    assert.equal(recipe.rounds(batch, 'taste', 'findings'), 2);
    assert.equal(recipe.loopBack(batch, 'taste', 'findings'), 'implement');
  });

  it('goes back along the route of a refused attempt that retried an attempt the route sent', () => {
    const retried: Event[] = [
      ...beforeImplement,
      ...built(1),
      ...tasteBlocked(1),
      scheduledAttempt('implement', 2, tasteRoute),
      startedAttempt('implement', 2, FIRST),
      failedBrewerAttempt('implement', 2),
      retriedAttempt('implement', 3),
      startedAttempt('implement', 3, FIRST),
      guardRefusedAttempt('implement', 3),
      ...gaugerRound(2),
    ];
    const { batch, scheduled } = afterGauger(retried, 2);
    assert.deepEqual(scheduled, ['implement#4']);
    assert.deepEqual(routeOfAttempt(batch, 4), tasteRoute);
    assert.equal(recipe.rounds(batch, 'taste', 'findings'), 1);
  });

  // A pull request's failed checks went back to the Cellarman, whose attempt the guard refused.
  const pullRequestRefused: Event[] = [
    ...beforeImplement,
    ...built(1),
    ...done('taste', 1, SECOND),
    scheduledAttempt(OPEN, 1),
    ...openedStep('b1', OPEN, 1, { pullRequest: fixPullRequest }),
    eventBuilders['batch.on_tap']({ batchId: 'b1', pullRequests: [fixPullRequest] }),
    checksFinished('b1', firstHead),
    ...refused(2, pullRequestRoute),
    ...gaugerRound(2),
  ];

  it("goes back to the Cellarman, not on to the red proof, when the refused round was a pull request's", () => {
    assert.deepEqual(afterGauger(pullRequestRefused, 2).scheduled, ['implement#3']);
  });

  it("goes back along the pull request's route, whose failed checks are the route input", () => {
    const { batch } = afterGauger(pullRequestRefused, 2);
    assert.deepEqual(routeOfAttempt(batch, 3), pullRequestRoute);
    const text = inputOf(batch, 3)?.text ?? '';
    assert.ok(
      text.startsWith(`Pull request ${fixPullRequest} failed its checks on ${firstHead}:`),
      text,
    );
    assert.match(text, /- ci \/ test \(check run\): failure/);
  });

  it("counts the refused round and the round after the Gauger as one round of the pull request's route", () => {
    const { batch } = afterGauger(pullRequestRefused, 2);
    assert.ok(batch.steps.get('implement')?.attempts.has(3), 'the Cellarman has no attempt 3');
    assert.equal(recipe.rounds(batch, OPEN, 'pull_request'), 1);
    assert.equal(recipe.loopBack(batch, OPEN, 'pull_request'), 'implement');
  });

  it('goes on in recipe order when the refused attempt was a first attempt with no route: regression test', () => {
    const plain: Event[] = [...beforeImplement, ...refused(1), ...gaugerRound(2)];
    assert.deepEqual(afterGauger(plain, 2).scheduled, ['red#2']);
  });
});
