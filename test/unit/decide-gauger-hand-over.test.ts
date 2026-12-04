// What goes back to the Gauger instead of stopping the batch (ADR 0528, amending ADR 0358): the
// findings of a Taster that name a place the Gauger's tests guard keeps, and the attempt of the
// Cellarman that the tests guard refused, once. Played through `decide` on the default deep-brew
// recipe.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import {
  type Event,
  MOST_RECORDED_FINDINGS,
  type ScheduleRoute,
} from '../../src/schemas/events.ts';
import {
  roundRef,
  scheduledAttempt,
  startedAttempt,
  succeededAttempt,
} from '../helpers/commit-round-events.ts';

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

const head: Event[] = [
  {
    type: 'batch.ordered',
    batchId: 'b1',
    order: { issue: 100 },
    routeBy: '2026-12-31T00:00:00.000Z',
  },
  {
    type: 'batch.recipe_chosen',
    batchId: 'b1',
    recipe: 'deep-brew',
    reason: 'a shared path',
    source: 'label',
  },
];

/** An attempt that ran and succeeded on `tip`, as a step of the batch's path before its end. */
const done = (stepId: string, attempt: number, tip: string, route?: ScheduleRoute): Event[] => [
  scheduledAttempt(stepId, attempt, route),
  startedAttempt(stepId, attempt, tip),
  succeededAttempt(stepId, attempt, tip),
];

const guardReason =
  'the guard testsUnchanged: the attempt changed or removed a line of the tests of step gauge, test/add.test.mjs: assert.ok(true);';

/** The attempt of the Cellarman the tests guard refused: a failed end its retry may answer. */
const refused = (attempt: number): Event[] => [
  scheduledAttempt('implement', attempt),
  startedAttempt('implement', attempt, FIRST),
  {
    type: 'step.finished',
    at: '2026-10-15T12:00:00.000Z',
    ...roundRef('implement', attempt),
    outcome: { kind: 'failed', retryable: true, reason: guardReason },
  },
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
      { kept: all.slice(0, MOST_RECORDED_FINDINGS), more: 1, ofGauger: [0, last] },
    ]);
  });
});

describe('the Cellarman attempt the tests guard refused goes to the Gauger once (ADR 0528)', () => {
  const finished = (attempt: number): Command => ({
    kind: 'finish',
    ...roundRef('implement', attempt),
    ending: { kind: 'failed', retryable: true, reason: guardReason },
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
  // round ends the batch as before, the Cellarman having had its two attempts.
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
