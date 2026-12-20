// The step after a Gauger round that committed nothing: the step a red proof proves is
// the Gauger's, and its red proof runs after every round of it, since the proof expects a failure
// and an earlier success of it says nothing of the tree. One round passes it over: the round the
// red proof itself sent back that ends with nothing to change on code the Cellarman built. Played
// through `decide` on the default deep-brew recipe.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import {
  failedBrewerAttempt,
  failedCheckAttempt,
  foundFindingsAttempt,
  refusedByGuardAttempt,
  retriedAttempt,
  roundRef,
  scheduledAttempt,
  startedAttempt,
  stuckOnFindings,
  succeededAttempt,
} from '../helpers/commit-round-events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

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

const head: Event[] = [
  eventBuilders['batch.ordered']({
    batchId: 'b1',
    order: { issue: 100 },
    routeBy: '2026-12-31T00:00:00.000Z',
  }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'deep-brew', reason: 'a shared path' }),
];

/** The Gauger's first attempt, which committed FIRST, and the red proof that passed on it. */
const gauged: Event[] = [
  scheduledAttempt('gauge', 1),
  startedAttempt('gauge', 1, BASE),
  succeededAttempt('gauge', 1, FIRST),
  scheduledAttempt('red', 1),
  startedAttempt('red', 1, FIRST),
  succeededAttempt('red', 1, undefined, true),
];

/** The attempts scheduled by the success of the Gauger's second attempt, which committed nothing. */
const afterGaugeAgain = (events: Event[]): string[] => {
  const command: Command = {
    kind: 'finish',
    ...roundRef('gauge', 2),
    ending: { kind: 'succeeded', output: null },
    tip: FIRST,
  };
  const decision = decide(fold([...head, ...gauged, ...events]), command, context);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  return decision.kind === 'accepted'
    ? decision.events.flatMap((event) =>
        event.type === 'step.scheduled' ? [`${event.stepId}#${event.attempt}`] : [],
      )
    : [];
};

describe('the step after a Gauger round that committed nothing (ADR 0514)', () => {
  it('runs the red proof again, though it passed on the same commit', () => {
    assert.deepStrictEqual(
      afterGaugeAgain([scheduledAttempt('gauge', 2), startedAttempt('gauge', 2, FIRST)]),
      ['red#2'],
    );
  });

  it('runs the red proof, not the step that sent the round back, when a findings round committed nothing', () => {
    assert.deepStrictEqual(
      afterGaugeAgain([
        scheduledAttempt('gauge', 2, { from: 'implement', why: 'findings' }),
        startedAttempt('gauge', 2, FIRST),
      ]),
      ['red#2'],
    );
  });
});

describe('a Gauger round its red proof sent back, with nothing to change (#2057)', () => {
  const CODE = 'd'.repeat(40);
  const NEWER = 'e'.repeat(40);
  const LATEST = 'f'.repeat(40);
  const REASON = 'the tests already pass on the committed code';

  /** An attempt of `stepId` that started at `at` and succeeded, on `tip` when it is a brewer's. */
  const passed = (stepId: string, attempt: number, at: string, tip?: string): Event[] => [
    scheduledAttempt(stepId, attempt),
    startedAttempt(stepId, attempt, at),
    succeededAttempt(stepId, attempt, tip),
  ];

  /** An attempt of `stepId` that started at `at` and ended blocked with findings. */
  const found = (stepId: string, attempt: number, at: string): Event[] => [
    scheduledAttempt(stepId, attempt),
    startedAttempt(stepId, attempt, at),
    foundFindingsAttempt(stepId, attempt),
  ];

  /** The Gauger's round `attempt` that the findings of `from` sent, which committed NEWER. */
  const sentByFindings = (from: string, attempt: number, at: string): Event[] => [
    scheduledAttempt('gauge', attempt, { from, why: 'findings' }),
    startedAttempt('gauge', attempt, at),
    succeededAttempt('gauge', attempt, NEWER),
  ];

  /** The red proof `red`, refusing those tests, and the Gauger's round `gauge` it sent. */
  const refused = (red: number, gauge: number): Event[] => [
    scheduledAttempt('red', red),
    startedAttempt('red', red, NEWER),
    failedCheckAttempt('red', red),
    scheduledAttempt('gauge', gauge, { from: 'red', why: 'failed' }),
    startedAttempt('gauge', gauge, NEWER),
  ];

  /** The first tests tasted, the Cellarman's round that committed CODE, the Finer and green. */
  const built: Event[] = [
    ...gauged,
    ...passed('taste-tests', 1, FIRST),
    ...passed('implement', 1, FIRST, CODE),
    ...passed('fine', 1, CODE, CODE),
    ...passed('green', 1, CODE),
  ];

  /** The Gauger's third round, sent by the red proof after Brett's findings on the built code. */
  const onBuiltCode: Event[] = [
    ...built,
    ...found('mutants', 1, CODE),
    ...sentByFindings('mutants', 2, CODE),
    ...refused(2, 3),
  ];

  /** A person's rewind to `toStepId` from the stop on Brett's findings on the built code. */
  const rewound = (toStepId: string): Event[] => [
    ...built,
    ...found('mutants', 1, CODE),
    stuckOnFindings('mutants', [
      {
        file: 'src/add.ts',
        line: 7,
        severity: 'major',
        why: 'the tests let add subtract',
        introduced: true,
      },
    ]),
    eventBuilders['batch.rewound']({ batchId: 'b1', toStepId }),
  ];

  const scheduledBy = (events: readonly Event[]): string[] =>
    events.flatMap((event) =>
      event.type === 'step.scheduled' ? [`${event.stepId}#${event.attempt}`] : [],
    );

  /** What `decide` does with `command` after `history`: its events, and the batch after them. */
  const decided = (history: readonly Event[], command: Command) => {
    const decision = decide(fold([...history]), command, context);
    assert.ok(decision.kind === 'accepted', JSON.stringify(decision));
    const events = decision.events as Event[];
    const after = [...history, ...events];
    const batch = fold(after).batches.get('b1');
    assert.ok(batch !== undefined, 'batch b1 is not in the state');
    return { events, after, scheduled: scheduledBy(events), lane: batch.lane };
  };

  /** The end of the Gauger's attempt `attempt`, blocked as `blockerKind`, after `events`. */
  const blockedGauger = (
    events: readonly Event[],
    attempt: number,
    blockerKind: 'unchanged' | 'environment',
  ) =>
    decided([...head, ...events], {
      kind: 'finish',
      ...roundRef('gauge', attempt),
      ending: { kind: 'blocked', blockerKind, summary: REASON },
    });

  /** The end of the Gauger's attempt `attempt` with nothing to change, after `events`. */
  const nothingLeft = (events: readonly Event[], attempt: number) =>
    blockedGauger(events, attempt, 'unchanged');

  const assertGoesOn = (ran: ReturnType<typeof decided>, next: string) => {
    assert.deepStrictEqual(
      { lane: ran.lane.kind, scheduled: ran.scheduled },
      { lane: 'brewing', scheduled: [next] },
    );
  };

  const assertStops = (ran: ReturnType<typeof decided>, expected = 'unchanged') => {
    assert.deepStrictEqual(ran.scheduled, []);
    assert.ok(ran.lane.kind === 'stuck', JSON.stringify(ran.lane));
    assert.ok(ran.lane.reason.kind === 'blocked', JSON.stringify(ran.lane.reason));
    const { stepId, blockerKind, summary } = ran.lane.reason;
    assert.deepStrictEqual(
      { stepId, blockerKind, summary },
      { stepId: 'gauge', blockerKind: expected, summary: REASON },
    );
  };

  it('a Gauger round with nothing to change after its red proof failed goes on past the red step once implement has succeeded', () => {
    assertGoesOn(nothingLeft(onBuiltCode, 3), 'taste-tests#2');
  });

  it('records why it passed over the red proof of a Gauger round with nothing to change', () => {
    const skipped = nothingLeft(onBuiltCode, 3).events.flatMap((event) =>
      event.type === 'step.skipped' ? [event] : [],
    );
    assert.deepStrictEqual(
      skipped.map(({ stepId }) => stepId),
      ['red'],
    );
    assert.match(skipped[0]?.when ?? '', /nothing to change/i);
  });

  it('goes on past the red step in a retry of the Gauger round that had nothing to change', () => {
    const retried = [
      ...onBuiltCode,
      failedBrewerAttempt('gauge', 3),
      retriedAttempt('gauge', 4),
      startedAttempt('gauge', 4, NEWER),
    ];
    assertGoesOn(nothingLeft(retried, 4), 'taste-tests#2');
  });

  it('goes on past the red step when implement succeeded and a later round of it ended with findings', () => {
    const failedSince = [
      ...built,
      ...found('mutants', 1, CODE),
      ...sentByFindings('mutants', 2, CODE),
      ...passed('red', 2, NEWER),
      ...passed('taste-tests', 2, NEWER),
      ...found('implement', 2, NEWER),
      ...sentByFindings('implement', 3, NEWER),
      ...refused(3, 4),
    ];
    assertGoesOn(nothingLeft(failedSince, 4), 'taste-tests#3');
  });

  it('goes on past the red step after a rewind to a step that follows implement', () => {
    const afterImplement = [
      ...rewound('mutants'),
      ...found('mutants', 2, CODE),
      ...sentByFindings('mutants', 2, CODE),
      ...refused(2, 3),
    ];
    assertGoesOn(nothingLeft(afterImplement, 3), 'taste-tests#2');
  });

  it('runs the red proof again after the next Gauger round, once it passed one over', () => {
    const ran = nothingLeft(onBuiltCode, 3);
    assertGoesOn(ran, 'taste-tests#2');
    const next: Event[] = [
      ...ran.after,
      startedAttempt('taste-tests', 2, NEWER),
      foundFindingsAttempt('taste-tests', 2),
      scheduledAttempt('gauge', 4, { from: 'taste-tests', why: 'findings' }),
      startedAttempt('gauge', 4, NEWER),
    ];
    const again = decided(next, {
      kind: 'finish',
      ...roundRef('gauge', 4),
      ending: { kind: 'succeeded', output: null },
      tip: LATEST,
    });
    assertGoesOn(again, 'red#3');
  });

  it('a Gauger round with nothing to change before implement ever succeeded still stops for a person', () => {
    const neverBuilt = [
      ...gauged,
      ...passed('taste-tests', 1, FIRST),
      ...found('implement', 1, FIRST),
      ...sentByFindings('implement', 2, FIRST),
      ...refused(2, 3),
    ];
    assertStops(nothingLeft(neverBuilt, 3));
  });

  it('a Gauger round with nothing to change after a rewind to before implement still stops for a person', () => {
    const beforeImplement = [
      ...rewound('gauge'),
      ...passed('gauge', 2, CODE, NEWER),
      ...refused(2, 3),
    ];
    assertStops(nothingLeft(beforeImplement, 3));
  });

  it('stops when the latest of two rewinds is to before implement, though the first was to a step after it', () => {
    const twiceRewound = [
      ...rewound('mutants'),
      ...found('mutants', 2, CODE),
      stuckOnFindings('mutants', []),
      eventBuilders['batch.rewound']({ batchId: 'b1', toStepId: 'gauge' }),
      ...passed('gauge', 2, CODE, NEWER),
      ...refused(2, 3),
    ];
    assertStops(nothingLeft(twiceRewound, 3));
  });

  it('a Gauger round with nothing to change after a rewind to implement still stops for a person while implement has not succeeded since', () => {
    const notBuiltAgain = [
      ...rewound('implement'),
      ...found('implement', 2, CODE),
      ...sentByFindings('implement', 2, CODE),
      ...refused(2, 3),
    ];
    assertStops(nothingLeft(notBuiltAgain, 3));
  });

  it('goes on past the red step after a rewind to before implement, once implement has succeeded again', () => {
    const builtAgain = [
      ...rewound('gauge'),
      ...passed('gauge', 2, CODE, NEWER),
      ...passed('red', 2, NEWER),
      ...passed('taste-tests', 2, NEWER),
      ...passed('implement', 2, NEWER, LATEST),
      ...passed('fine', 2, LATEST, LATEST),
      ...passed('green', 2, LATEST),
      ...found('mutants', 2, LATEST),
      ...sentByFindings('mutants', 3, LATEST),
      ...refused(3, 4),
    ];
    assertGoesOn(nothingLeft(builtAgain, 4), 'taste-tests#3');
  });

  it('a Gauger round that findings sent back, with nothing to change, still stops for a person', () => {
    const byFindings = [
      ...built,
      ...found('mutants', 1, CODE),
      scheduledAttempt('gauge', 2, { from: 'mutants', why: 'findings' }),
      startedAttempt('gauge', 2, CODE),
    ];
    assertStops(nothingLeft(byFindings, 2));
  });

  it('a Gauger round the tests guard sent the refused Cellarman to, with nothing to change, still stops for a person', () => {
    const handedOver = [
      ...built,
      ...found('mutants', 1, CODE),
      ...sentByFindings('mutants', 2, CODE),
      ...passed('red', 2, NEWER),
      ...passed('taste-tests', 2, NEWER),
      scheduledAttempt('implement', 2),
      startedAttempt('implement', 2, NEWER),
      refusedByGuardAttempt('implement', 2),
      scheduledAttempt('gauge', 3, { from: 'implement', why: 'failed' }),
      startedAttempt('gauge', 3, NEWER),
    ];
    assertStops(nothingLeft(handedOver, 3));
  });

  it('a Gauger round its red proof sent back that hits an environment wall still stops for a person', () => {
    assertStops(blockedGauger(onBuiltCode, 3, 'environment'), 'environment');
  });
});
