// What a stop recommends from the facts Foedrum recorded (#1283, amending ADR 0467): when the last
// two attempts of the step in the run failed for the same reason, retry is not recommended, since it
// runs the same step on the same code. A stop that matches no rule keeps the line that says Foedrum
// cannot tell which option is right.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatStuck } from '../../src/cli/stuck.ts';
import { calledAs } from '../../src/engine/claim-orders.ts';
import type { Attempt, Batch, Step } from '../../src/engine/fold.ts';
import { cannotTellText } from '../../src/engine/stuck-text.ts';
import type { StuckReason } from '../../src/schemas/events.ts';
import { statusCommentOf } from '../helpers/status-comment.ts';
import { blockOf, stateOf, stuckBatch } from '../helpers/stuck-reasons.ts';

const OFFERED = ['retry', 'skip', 'recipe', 'rewind', 'cancel'] as const;
const CANNOT_TELL = 'Foedrum cannot tell which option is right: read';

/** An attempt of its step that finished failed, retryable, for `reason`. */
const failed = (attempt: number, reason: string): Attempt => ({
  phase: 'finished',
  attempt,
  deadlineAt: '2026-11-29T21:00:00.000Z',
  startedAt: '2026-11-29T20:00:00.000Z',
  finishedAt: '2026-11-29T20:01:00.000Z',
  outcome: { kind: 'failed', retryable: true, reason },
});

/** The step `id` with one failed attempt per reason, numbered from `first`. */
const stepOf = (id: string, reasons: readonly string[], first = 1): Step => ({
  id,
  inputs: [],
  attempts: new Map(reasons.map((reason, n) => [first + n, failed(first + n, reason)])),
});

const exhausted = (stepId: string, attempts: number, lastReason: string): StuckReason => ({
  kind: 'attempts_exhausted',
  stepId,
  attempts,
  lastReason,
});

/** A batch Stuck on the attempts of `green`, which failed for `reasons` one after the other. */
const greenFailed = (reasons: readonly string[], more: Partial<Batch> = {}): Batch =>
  stuckBatch(exhausted('green', reasons.length, reasons.at(-1) ?? ''), OFFERED, {
    steps: new Map([['green', stepOf('green', reasons)]]),
    ...more,
  });

const textOf = (batch: Batch, command = (text: string): string => text): string => {
  const { lane } = batch;
  assert.equal(lane.kind, 'stuck');
  return cannotTellText(batch, lane.reason, '41', command);
};

/** The stop of `child`, one of two steps of a parallel group, each with its own failed attempts. */
const group = (child: string, a: readonly string[], b: readonly string[]): Batch =>
  stuckBatch(exhausted(child, 2, 'x'), OFFERED, {
    steps: new Map([
      ['child-a', stepOf('child-a', a)],
      ['child-b', stepOf('child-b', b)],
    ]),
  });

describe('a stop that recommends from the same failure reason twice (#1283)', () => {
  it('does not recommend retry when the last two attempts failed for the same reason', () => {
    const text = textOf(greenFailed(['tests fail', 'tests fail']));
    assert.match(text, /does not recommend foedrum retry 41/);
    assert.match(text, /last two attempts/);
    assert.match(text, /tests fail/);
    assert.match(text, /same step on the same code/);
    assert.doesNotMatch(text, /cannot tell/);
  });

  it('writes the command of the option as the surface shows commands', () => {
    const text = textOf(greenFailed(['tests fail', 'tests fail']), (word) => `<${word}>`);
    assert.match(text, /<foedrum retry 41>/);
  });

  it('reads the last two attempts of three, not the first two', () => {
    const text = textOf(greenFailed(['lint fails', 'tests fail', 'tests fail']));
    assert.match(text, /does not recommend foedrum retry 41/);
    assert.match(text, /tests fail/);
  });

  it('counts the two attempts of the run since a rewind, whatever came before it', () => {
    const batch = greenFailed(['lint fails', 'tests fail', 'tests fail'], {
      runStarts: { green: 2 },
    });
    assert.match(textOf(batch), /does not recommend foedrum retry 41/);
  });

  it('counts the attempts of a parallel child on their own: the stop of one child', () => {
    const text = textOf(group('child-a', ['x', 'x'], ['x', 'y']));
    assert.match(text, /does not recommend foedrum retry 41/);
    assert.doesNotMatch(text, /cannot tell/);
  });

  it('writes the recommendation after the options in foedrum stuck', () => {
    const batch = greenFailed(['tests fail', 'tests fail']);
    const called = calledAs(stateOf(batch), batch);
    const lines = blockOf(formatStuck(stateOf(batch)), batch.id).map((line) => line.trim());
    const last = lines.findLastIndex((line) => line.startsWith('foedrum '));
    const at = lines.findIndex((line) => line.startsWith('Foedrum does not recommend'));
    assert.ok(last >= 0, lines.join('\n'));
    assert.ok(at > last, lines.join('\n'));
    assert.ok(lines[at]?.includes(`foedrum retry ${called}`), lines.join('\n'));
    assert.ok(!lines.some((line) => line.startsWith(CANNOT_TELL)), lines.join('\n'));
  });

  it('writes the recommendation after the options in the status comment', () => {
    const batch = greenFailed(['tests fail', 'tests fail']);
    const called = calledAs(stateOf(batch), batch);
    const lines = statusCommentOf(batch, { called })
      .split('\n')
      .map((line) => line.replaceAll('`', '').trim());
    const last = lines.findLastIndex((line) => line.startsWith('- foedrum '));
    const at = lines.findIndex((line) => line.startsWith('Foedrum does not recommend'));
    assert.ok(last >= 0, lines.join('\n'));
    assert.ok(at > last, lines.join('\n'));
    assert.ok(lines[at]?.includes(`foedrum retry ${called}`), lines.join('\n'));
    assert.ok(!lines.some((line) => line.startsWith(CANNOT_TELL)), lines.join('\n'));
  });
});

describe('a stop that matches no rule keeps the line that says Foedrum cannot tell (#1283)', () => {
  const keeps = (batch: Batch): void => {
    assert.equal(textOf(batch), `${CANNOT_TELL} the batch's replay with foedrum replay 41.`);
  };

  it('keeps it for two different reasons', () => {
    keeps(greenFailed(['lint fails', 'tests fail']));
  });

  it('keeps it for one attempt', () => {
    keeps(greenFailed(['tests fail']));
  });

  it('keeps it when the same reason is the first two of three, not the last two', () => {
    keeps(greenFailed(['tests fail', 'tests fail', 'lint fails']));
  });

  it('keeps it when the same reason is the first and the last of three, not in a row', () => {
    keeps(greenFailed(['tests fail', 'lint fails', 'tests fail']));
  });

  it('keeps it for one equal reason before a rewind and one after', () => {
    keeps(greenFailed(['tests fail', 'tests fail'], { runStarts: { green: 2 } }));
  });

  it('keeps it for a child whose own attempts differ, where its sibling failed the same twice', () => {
    keeps(group('child-b', ['x', 'x'], ['x', 'y']));
  });
});
