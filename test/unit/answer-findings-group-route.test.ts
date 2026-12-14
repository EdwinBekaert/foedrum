// What the round a person's `fix` answer sends back reads of a parallel group's stop: the stop
// keeps no step per finding, so each finding marked fix is given to the child whose attempt
// recorded it, as the group's own round names it. Pure: the events are folded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findingsRouteOf, type GroupOf, routeOf } from '../../src/brewers/attempt-routes.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event, OpenFinding } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { longName, noDeadline } from '../helpers/findings-stop.ts';

const at = '2026-10-15T12:00:00.000Z';
const batchId = 'b1';
const round = { batchId, stepId: 'implement', attempt: 2 };
const groupOf: GroupOf = (stepId) =>
  stepId === 'correctness' || stepId === 'security'
    ? { group: 'review', lenses: [stepId] }
    : undefined;

/**
 * The batch Stuck at the group's first child with `open` open, after correctness recorded `own` and
 * security `other`, and a person's answer `fix` sent it back to implement.
 */
const answered = (own: OpenFinding[], other: OpenFinding[], open: OpenFinding[], fix: number[]) => {
  const ref = (stepId: string, attempt: number) => ({ batchId, stepId, attempt });
  const blocked = (stepId: string, findings: OpenFinding[]): Event[] => [
    eventBuilders['step.scheduled']({ ...ref(stepId, 1), deadlineAt: at }),
    eventBuilders['step.started']({ at, ...ref(stepId, 1) }),
    eventBuilders['step.finished']({
      at,
      ...ref(stepId, 1),
      outcome: { kind: 'failed', retryable: false, reason: 'blocked (findings): changes' },
      findings: { kept: findings, more: 0 },
    }),
  ];
  const events: Event[] = [
    eventBuilders['batch.ordered']({ batchId, order: { issue: 100 }, routeBy: at }),
    recipeChosenBy.label({ batchId, recipe: 'nip', reason: 'label' }),
    eventBuilders['step.scheduled']({ ...ref('implement', 1), deadlineAt: at }),
    eventBuilders['step.started']({ at, ...ref('implement', 1) }),
    eventBuilders['step.finished']({
      at,
      ...ref('implement', 1),
      outcome: { kind: 'succeeded', output: null },
    }),
    ...blocked('correctness', own),
    ...blocked('security', other),
    eventBuilders['batch.stuck']({
      at,
      batchId,
      reason: {
        kind: 'blocked',
        stepId: 'correctness',
        blockerKind: 'findings',
        summary: 'changes',
        roundsOut: { rounds: 1, open, more: 0 },
      },
      options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
      remindAt: at,
    }),
    eventBuilders['batch.resumed']({
      batchId,
      by: 'octocat',
      via: 'terminal',
      action: 'answer',
      findings: {
        fix,
        ignore: open.flatMap((_, each) => (fix.includes(each + 1) ? [] : [each + 1])),
      },
    }),
    eventBuilders['step.scheduled']({
      ...round,
      deadlineAt: at,
      route: { from: 'correctness', why: 'findings' },
    }),
  ];
  const batch = fold(events).batches.get(batchId);
  assert.ok(batch !== undefined);
  return batch;
};

describe('the round a fix answer sends back from a parallel group (ADR 0469, ADR 0349)', () => {
  it('names the child that raised a finding marked fix, in its route input and the findings its brewer answers', () => {
    const batch = answered([noDeadline], [longName], [noDeadline, longName], [2]);
    assert.deepStrictEqual(findingsRouteOf(batch, round, groupOf), {
      from: 'correctness',
      findings: [{ step: 'security', file: 'src/b.ts', line: 9 }],
    });
    const planned = routeOf(batch, round, () => undefined, undefined, groupOf);
    assert.ok(planned !== undefined, 'the fix round has no route input');
    assert.match(
      planned.text,
      /Of step security, in the same parallel group:\n- minor in src\/b\.ts:9.*the helper has a long name/,
    );
    assert.ok(!planned.text.includes(noDeadline.why), planned.text);
  });

  it('leaves the first child, the step the stop names, without a step of its own', () => {
    const batch = answered([noDeadline], [longName], [noDeadline, longName], [1, 2]);
    assert.deepStrictEqual(findingsRouteOf(batch, round, groupOf), {
      from: 'correctness',
      findings: [
        { file: 'src/a.ts', line: 3 },
        { step: 'security', file: 'src/b.ts', line: 9 },
      ],
    });
    const planned = routeOf(batch, round, () => undefined, undefined, groupOf);
    assert.ok(planned !== undefined, 'the fix round has no route input');
    const text = planned.text;
    assert.ok(
      text.indexOf(noDeadline.why) < text.indexOf('Of step security'),
      `the first child's finding comes first: ${text}`,
    );
  });

  it("credits a finding both children raised to the stop's own step", () => {
    const batch = answered([noDeadline], [noDeadline], [noDeadline], [1]);
    assert.deepStrictEqual(findingsRouteOf(batch, round, groupOf), {
      from: 'correctness',
      findings: [{ file: 'src/a.ts', line: 3 }],
    });
    const planned = routeOf(batch, round, () => undefined, undefined, groupOf);
    assert.ok(planned !== undefined, 'the fix round has no route input');
    assert.ok(!planned.text.includes('Of step'), planned.text);
  });
});
