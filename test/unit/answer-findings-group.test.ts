// What a Taster of a parallel group is shown of the findings a person ignored at the group's stop
// (ADR 0469): the stop is recorded at the group's first child, and every child's rounds read it.
// Pure: the events are folded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { earlierFindingsInput, earlierRoundsOf } from '../../src/brewers/attempt-plan.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event, OpenFinding } from '../../src/schemas/events.ts';
import { longName, noDeadline } from '../helpers/findings-stop.ts';

const at = '2026-10-15T12:00:00.000Z';
const batchId = 'b1';

/** A finding about the change as a whole, which has no place. */
const asAWhole = {
  severity: 'minor',
  why: 'the change has no summary',
  introduced: true,
} as const;

/** Security's round 1: it raised the helper's name, the same place for another defect, and one about the whole. */
const securityRound = [
  longName,
  { ...longName, why: 'the helper shadows a global' },
  { ...asAWhole, why: 'the change has no tests' },
  asAWhole,
];

const events = (): Event[] => {
  const blocked = (stepId: string, findings: readonly OpenFinding[]): Event[] => [
    { type: 'step.scheduled', batchId, stepId, attempt: 1, deadlineAt: at },
    { type: 'step.started', at, batchId, stepId, attempt: 1 },
    {
      type: 'step.finished',
      at,
      batchId,
      stepId,
      attempt: 1,
      outcome: { kind: 'failed', retryable: false, reason: 'blocked (findings): changes' },
      findings: { kept: [...findings], more: 0 },
    },
  ];
  return [
    { type: 'batch.ordered', batchId, order: { issue: 100 }, routeBy: at },
    { type: 'batch.recipe_chosen', batchId, recipe: 'nip', reason: 'label', source: 'label' },
    ...blocked('correctness', [noDeadline]),
    ...blocked('security', securityRound),
    // The stop of the group is at its first child, with the findings of both children open.
    {
      type: 'batch.stuck',
      at,
      batchId,
      reason: {
        kind: 'blocked',
        stepId: 'correctness',
        blockerKind: 'findings',
        summary: 'changes',
        roundsOut: { rounds: 1, open: [noDeadline, longName, asAWhole], more: 0 },
      },
      options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
      remindAt: at,
    },
    {
      type: 'batch.resumed',
      batchId,
      by: 'octocat',
      via: 'terminal',
      action: 'answer',
      findings: { fix: [1], ignore: [2, 3] },
    },
    { type: 'step.scheduled', batchId, stepId: 'security', attempt: 2, deadlineAt: at },
  ];
};

describe('what a Taster of a parallel group is shown of the ignored findings (ADR 0469)', () => {
  const security = (): string => {
    const batch = fold(events()).batches.get(batchId);
    assert.ok(batch !== undefined);
    return earlierFindingsInput(
      'security',
      earlierRoundsOf(batch, { batchId, stepId: 'security', attempt: 2 }),
    ).text;
  };

  it('shows a Taster that is not the first child the finding ignored at the stop as ignored', () => {
    assert.match(security(), /the helper has a long name\n {2}ignored by octocat/);
  });

  it('shows a finding about the whole change as ignored only when its why is the same', () => {
    const text = security();
    assert.match(text, /the change has no summary\n {2}ignored by octocat/);
    assert.match(text, /the change has no tests\n {2}open/);
  });

  it('shows another finding at the place of an ignored one as open', () => {
    assert.match(security(), /the helper shadows a global\n {2}open/);
  });
});
