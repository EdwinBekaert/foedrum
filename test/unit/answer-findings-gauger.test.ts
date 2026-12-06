// What a person's fix on a finding about a test file the batch's Gauger committed does: it goes to
// the Gauger, as the Cellarman's findings route hands it on, and the other fixes go along the step's
// findings route. Pure: the events the engine decides are folded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { answerFindings } from '../helpers/answer-findings.ts';
import { eventBuilders } from '../helpers/events.ts';
import {
  accepted,
  at,
  refusedWith,
  scheduledBy,
  stopWithGaugerSkipped,
  stopWithOpenFindings,
  withGauger,
  withoutGauger,
} from '../helpers/gauger-answer-stop.ts';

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
      [
        ...stopped,
        ...answer,
        eventBuilders['step.started']({ at, batchId, stepId: 'gauge', attempt }),
      ],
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
