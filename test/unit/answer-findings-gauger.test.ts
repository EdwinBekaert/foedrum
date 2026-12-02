// What a person's fix on a finding about a test file the batch's Gauger committed does: it goes to
// the Gauger, as the Cellarman's findings route hands it on, and the other fixes go along the step's
// findings route (ADR 0506, amending ADR 0469). Pure: the events the engine decides are folded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { answerFindings } from '../helpers/answer-findings.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { findingsStopEvents } from '../helpers/findings-stop.ts';

const at = '2026-10-15T12:00:00.000Z';
/** Finding 1 of the stop: about a test file the Gauger committed. */
const onTest = {
  file: 'test/unit/poll.test.ts',
  line: 12,
  severity: 'major',
  why: 'the test never fails when the poll has no deadline',
  introduced: true,
} as const;
/** Finding 2 of the stop: about code. */
const onCode = {
  file: 'src/poll.ts',
  line: 3,
  severity: 'major',
  why: 'the poll has no deadline',
  introduced: true,
} as const;
const open = [onTest, onCode] as const;

const withGauger = (skips: Record<string, string> = {}): Context => ({
  now: new Date(at),
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({
    stout: fakeRecipe({
      steps: ['gauge', 'implement', 'taste', 'tidy'],
      routes: { taste: { findings: 'implement' } },
      proven: 'gauge',
      skips,
      maxRounds: 1,
      pullRequests: [],
    }),
  }),
});
const withoutGauger: Context = {
  ...withGauger(),
  recipes: fakeRecipes({
    stout: fakeRecipe({
      steps: ['implement', 'taste', 'tidy'],
      routes: { taste: { findings: 'implement' } },
      maxRounds: 1,
      pullRequests: [],
    }),
  }),
};

/** The findings stop of the helper, holding the two findings above instead of its own. */
const stopWithOpenFindings = (): Event[] =>
  findingsStopEvents({ at }).map((event) => {
    if (event.type === 'step.finished' && event.findings !== undefined) {
      return { ...event, findings: { ...event.findings, kept: open.map((each) => ({ ...each })) } };
    }
    if (event.type === 'batch.stuck' && event.reason.kind === 'blocked') {
      const roundsOut = { rounds: 1, open: open.map((each) => ({ ...each })), more: 0 };
      return { ...event, reason: { ...event.reason, roundsOut } };
    }
    return event;
  });
/** The stop with the batch's Gauger step skipped. */
const stopWithGaugerSkipped = (): Event[] => {
  const [ordered, chosen, ...rest] = stopWithOpenFindings();
  assert.ok(ordered !== undefined && chosen !== undefined);
  return [
    ordered,
    chosen,
    { type: 'step.skipped', batchId: 'b1', stepId: 'gauge', when: 'recipe.gauge' },
    ...rest,
  ];
};

const accepted = (events: readonly Event[], command: Parameters<typeof decide>[1], on: Context) => {
  const decision = decide(fold(events), command, on);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  return decision.kind === 'accepted' ? decision.events : [];
};
const scheduledBy = (events: readonly Event[]) =>
  events.flatMap((event) => (event.type === 'step.scheduled' ? [event] : []));
const refusedWith = (
  events: readonly Event[],
  command: Parameters<typeof decide>[1],
  on: Context,
  reasonText: RegExp,
): void => {
  const decision = decide(fold(events), command, on);
  assert.equal(decision.kind, 'refused', JSON.stringify(decision));
  assert.match(decision.kind === 'refused' ? decision.reason : '', reasonText);
};

describe('a fix on a finding about a test file the batch’s Gauger committed (ADR 0506)', () => {
  it('schedules the Gauger along the findings of the step that stopped', () => {
    const events = accepted(
      stopWithOpenFindings(),
      answerFindings([1], [2], { gauger: [1] }),
      withGauger(),
    );
    assert.deepStrictEqual(
      scheduledBy(events).map(({ stepId, route }) => ({ stepId, route })),
      [{ stepId: 'gauge', route: { from: 'taste', why: 'findings' } }],
    );
  });

  it('runs the Gauger’s round first when the answer marks a code finding fix too, and no code round yet', () => {
    const events = accepted(
      stopWithOpenFindings(),
      answerFindings([1, 2], [], { gauger: [1] }),
      withGauger(),
    );
    assert.deepStrictEqual(
      scheduledBy(events).map(({ stepId }) => stepId),
      ['gauge'],
    );
  });

  it('goes on to the code round, the findings round of the step that stopped, once the Gauger’s passed', () => {
    const stopped = stopWithOpenFindings();
    const answer = accepted(stopped, answerFindings([1, 2], [], { gauger: [1] }), withGauger());
    const gauger = scheduledBy(answer).find(({ stepId }) => stepId === 'gauge');
    assert.ok(gauger !== undefined, 'the answer schedules the Gauger');
    const { batchId, attempt } = gauger;
    const events = accepted(
      [...stopped, ...answer, { type: 'step.started', at, batchId, stepId: 'gauge', attempt }],
      {
        kind: 'finish',
        batchId,
        stepId: 'gauge',
        attempt,
        ending: { kind: 'succeeded', output: null },
      },
      withGauger(),
    );
    assert.deepStrictEqual(
      scheduledBy(events).map(({ stepId, route }) => ({ stepId, route })),
      [{ stepId: 'implement', route: { from: 'taste', why: 'findings' } }],
    );
  });

  it('is refused with the ways on when the batch skipped its Gauger step, and nothing is recorded', () => {
    refusedWith(
      stopWithGaugerSkipped(),
      answerFindings([1], [2], { gauger: [1] }),
      withGauger({ gauge: 'recipe.gauge' }),
      /gauge.*was skipped.*ignore.*rewind.*recipe/,
    );
  });

  it('is refused with the ways on when the recipe has no Gauger', () => {
    refusedWith(
      stopWithOpenFindings(),
      answerFindings([1], [2], { gauger: [1] }),
      withoutGauger,
      /Gauger.*ignore.*rewind.*recipe/,
    );
  });
});

describe('a fix that is no finding about a test file the Gauger committed (ADR 0506)', () => {
  it('still schedules the step’s findings route, with the test file’s finding ignored', () => {
    const events = accepted(
      stopWithOpenFindings(),
      answerFindings([2], [1], { gauger: [1] }),
      withGauger(),
    );
    assert.deepStrictEqual(
      scheduledBy(events).map(({ stepId, route }) => ({ stepId, route })),
      [{ stepId: 'implement', route: { from: 'taste', why: 'findings' } }],
    );
  });

  it('schedules the step’s findings route for a fix on a test file’s finding the answer does not mark as the Gauger’s', () => {
    const events = accepted(stopWithOpenFindings(), answerFindings([1], [2]), withGauger());
    assert.deepStrictEqual(
      scheduledBy(events).map(({ stepId, route }) => ({ stepId, route })),
      [{ stepId: 'implement', route: { from: 'taste', why: 'findings' } }],
    );
  });

  it('goes on past the step for an ignore of a test file’s finding, with the Gauger skipped', () => {
    const events = accepted(
      stopWithGaugerSkipped(),
      answerFindings([], [1, 2], { gauger: [1] }),
      withGauger({ gauge: 'recipe.gauge' }),
    );
    assert.ok(events.some(({ type }) => type === 'batch.resumed'));
  });
});
