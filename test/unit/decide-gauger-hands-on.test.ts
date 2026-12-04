// What a lone Taster's findings do once the Gauger's round they sent succeeds (ADR 0528): the
// findings that are not the Gauger's go to the code round along the Taster's own findings route, as
// a person's answer hands its code findings on (ADR 0506); a round with none waiting, and a round a
// person's answer sent, hand on nothing. Played through `decide` on a recipe whose steps are gauge,
// implement, taste and tidy.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Context, Ending } from '../../src/engine/decide.ts';
import type { Event } from '../../src/schemas/events.ts';
import { answerFindings } from '../helpers/answer-findings.ts';
import {
  foundFindingsAttempt,
  roundRef,
  scheduledAttempt,
  startedAttempt,
  succeededAttempt,
} from '../helpers/commit-round-events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { findingsStopEvents } from '../helpers/findings-stop.ts';
import {
  accepted,
  onCode,
  onTest,
  scheduledBy,
  stopWithOpenFindings,
  withGauger,
} from '../helpers/gauger-answer-stop.ts';

const on: Context = withGauger({}, 5);
const tip = 'c'.repeat(40);

/** A batch whose Cellarman has written and whose Taster is reading. */
const tasting: Event[] = [
  ...findingsStopEvents().slice(0, 2),
  scheduledAttempt('implement', 1),
  startedAttempt('implement', 1, tip),
  succeededAttempt('implement', 1, tip),
  scheduledAttempt('taste', 1),
  startedAttempt('taste', 1, tip),
];

/** The Taster asks for changes: one finding in a test, one in code; `ofGauger` of them the Gauger's. */
const asked = (ofGauger: readonly number[]): Ending => ({
  kind: 'blocked',
  blockerKind: 'findings',
  summary: 'The Taster asks for changes',
  findings: [{ ...onTest }, { ...onCode }],
  ofGauger,
});

/** The Gauger's round that the Taster's end scheduled, run to its success; the events after it. */
const afterGauger = (before: readonly Event[], ending: Ending, context = on): Event[] => {
  const ended = [
    ...before,
    ...accepted(before, { kind: 'finish', ...roundRef('taste', 1), ending }, context),
  ];
  const gauge = scheduledBy(ended).findLast(({ stepId }) => stepId === 'gauge');
  assert.ok(gauge !== undefined, 'the Gauger is scheduled');
  const running = [...ended, startedAttempt('gauge', gauge.attempt, tip)];
  return accepted(
    running,
    {
      kind: 'finish',
      ...roundRef('gauge', gauge.attempt),
      ending: { kind: 'succeeded', output: null },
    },
    context,
  );
};
const routesOf = (events: readonly Event[]) =>
  scheduledBy(events).map(({ stepId, route }) => ({ stepId, route }));

describe('the findings a lone Taster leaves for the code round once the Gauger’s round succeeds (ADR 0528)', () => {
  it('goes to the code round along the Taster’s route when a finding is not the Gauger’s', () => {
    assert.deepEqual(routesOf(afterGauger(tasting, asked([0]))), [
      { stepId: 'implement', route: { from: 'taste', why: 'findings' } },
    ]);
  });

  it('leaves the line to go on, with no route, when every finding was the Gauger’s', () => {
    assert.deepEqual(routesOf(afterGauger(tasting, asked([0, 1]))), [
      { stepId: 'implement', route: undefined },
    ]);
  });

  it('hands on nothing from a round a person’s answer sent to the Gauger alone', () => {
    // The Taster's end names finding 1 as the Gauger's, and the person fixes that one and ignores
    // the other: the Gauger's round is the answer's, and nothing waits for the code round.
    const stop = stopWithOpenFindings().map(
      (event): Event =>
        event.type === 'step.finished' && event.stepId === 'taste' && event.findings !== undefined
          ? { ...event, findings: { ...event.findings, ofGauger: [0] } }
          : event,
    );
    const answered = [...stop, ...accepted(stop, answerFindings([1], [2], { gauger: [1] }), on)];
    const gauge = scheduledBy(answered).findLast(({ stepId }) => stepId === 'gauge');
    assert.ok(gauge !== undefined, 'the answer sends the Gauger');
    const running = [...answered, startedAttempt('gauge', gauge.attempt, tip)];
    const done = accepted(
      running,
      {
        kind: 'finish',
        ...roundRef('gauge', gauge.attempt),
        ending: { kind: 'succeeded', output: null },
      },
      on,
    );
    assert.deepEqual(routesOf(done), [{ stepId: 'implement', route: undefined }]);
  });

  it('hands on nothing from a round the Taster’s own route to the Gauger sent', () => {
    const toGauger: Context = {
      ...on,
      recipes: fakeRecipes({
        stout: fakeRecipe({
          steps: ['gauge', 'implement', 'taste', 'tidy'],
          routes: { taste: { findings: 'gauge' } },
          proven: 'gauge',
          maxRounds: 5,
          pullRequests: [],
        }),
      }),
    };
    assert.deepEqual(routesOf(afterGauger(tasting, asked([0]), toGauger)), [
      { stepId: 'implement', route: undefined },
    ]);
  });

  it('hands on nothing from a round whose Taster recorded no findings', () => {
    const events = [
      ...tasting,
      foundFindingsAttempt('taste', 1),
      scheduledAttempt('gauge', 1, { from: 'taste', why: 'findings' }),
      startedAttempt('gauge', 1, tip),
    ];
    const done = accepted(
      events,
      { kind: 'finish', ...roundRef('gauge', 1), ending: { kind: 'succeeded', output: null } },
      on,
    );
    assert.deepEqual(routesOf(done), [{ stepId: 'implement', route: undefined }]);
  });

  it('hands on nothing from a round whose Taster never ran', () => {
    const events = [
      ...findingsStopEvents().slice(0, 2),
      scheduledAttempt('gauge', 1, { from: 'taste', why: 'findings' }),
      startedAttempt('gauge', 1, tip),
    ];
    const done = accepted(
      events,
      { kind: 'finish', ...roundRef('gauge', 1), ending: { kind: 'succeeded', output: null } },
      on,
    );
    assert.deepEqual(routesOf(done), [{ stepId: 'implement', route: undefined }]);
  });
});
