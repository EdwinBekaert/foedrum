// What the fold records of an answer at a parallel group's stop when one child blocked on findings
// without recording any. Pure: the events are folded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import type { Event, OpenFinding } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { noDeadline } from '../helpers/findings-stop.ts';

const at = '2026-10-15T12:00:00.000Z';
const batchId = 'b1';

const blocked = (stepId: string, findings?: readonly OpenFinding[]): Event[] => [
  eventBuilders['step.scheduled']({ batchId, stepId, attempt: 1, deadlineAt: at }),
  eventBuilders['step.started']({ at, batchId, stepId, attempt: 1 }),
  eventBuilders['step.finished']({
    at,
    batchId,
    stepId,
    attempt: 1,
    outcome: { kind: 'failed', retryable: false, reason: 'blocked (findings): changes' },
    ...(findings === undefined ? {} : { findings: { kept: [...findings], more: 0 } }),
  }),
];

describe('an answer at the stop of a group whose second child recorded no findings (ADR 0491)', () => {
  const batch = () => {
    const events: Event[] = [
      eventBuilders['batch.ordered']({ batchId, order: { issue: 100 }, routeBy: at }),
      recipeChosenBy.label({ batchId, recipe: 'nip', reason: 'label' }),
      ...blocked('correctness', [noDeadline]),
      ...blocked('security'),
      eventBuilders['batch.stuck']({
        at,
        batchId,
        reason: {
          kind: 'blocked',
          stepId: 'correctness',
          blockerKind: 'findings',
          summary: 'changes',
          roundsOut: { rounds: 1, open: [noDeadline], more: 0 },
        },
        options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
        remindAt: at,
      }),
      eventBuilders['batch.resumed']({
        batchId,
        by: 'octocat',
        via: 'terminal',
        action: 'answer',
        findings: { fix: [], ignore: [1] },
      }),
    ];
    const found = fold(events).batches.get(batchId);
    assert.ok(found !== undefined);
    return found;
  };

  it('records the ignored finding at the child that recorded it', () => {
    assert.deepStrictEqual(batch().ignored, [
      { stepId: 'correctness', by: 'octocat', finding: noDeadline },
    ]);
  });

  it('marks the answered attempt of both children, the one with no findings too', () => {
    assert.deepStrictEqual(
      [...(batch().answered ?? new Map())].sort(),
      [
        ['correctness', 1],
        ['security', 1],
      ].sort(),
    );
  });
});

describe('an ignored finding that no blocked attempt recorded (ADR 0491)', () => {
  it("is recorded at the stop's own step, not at the first blocked child", () => {
    const events: Event[] = [
      eventBuilders['batch.ordered']({ batchId, order: { issue: 100 }, routeBy: at }),
      recipeChosenBy.label({ batchId, recipe: 'nip', reason: 'label' }),
      ...blocked('correctness'),
      ...blocked('security'),
      eventBuilders['batch.stuck']({
        at,
        batchId,
        reason: {
          kind: 'blocked',
          stepId: 'security',
          blockerKind: 'findings',
          summary: 'changes',
          roundsOut: { rounds: 1, open: [noDeadline], more: 0 },
        },
        options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
        remindAt: at,
      }),
      eventBuilders['batch.resumed']({
        batchId,
        by: 'octocat',
        via: 'terminal',
        action: 'answer',
        findings: { fix: [], ignore: [1] },
      }),
    ];
    assert.deepStrictEqual(fold(events).batches.get(batchId)?.ignored, [
      { stepId: 'security', by: 'octocat', finding: noDeadline },
    ]);
  });
});
