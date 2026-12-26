// What a batch that both reviews a plan and builds leaves to do: the planner answers only the major
// findings of a review, so its answers are paired with those and never with a note before them.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { followOnsOf } from '../../src/engine/follow-on-issues.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Disposition, KeptFinding } from '../../src/schemas/out-doc.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { alternatives, subOrder } from '../helpers/mash-plan.ts';

const batchId = 'b1';
const deadlineAt = '2026-10-26T10:00:00.000Z';
const at = '2026-10-15T12:00:00.000Z';
type Outcome = Extract<Event, { type: 'step.finished' }>['outcome'];

const planned = (...dispositions: Disposition[]): Outcome => ({
  kind: 'succeeded',
  output: {
    status: 'done',
    summary: 'planned',
    assumptions: [],
    subOrders: [subOrder('schema')],
    alternatives,
    dispositions,
  },
});
const asksChanges: Outcome = {
  kind: 'failed',
  retryable: false,
  reason: 'blocked (findings): the Taster asks for changes: fix it',
};

/** An attempt that ran to `outcome`, sent back by `from` when given, blocked with `kept`. */
const ran = (
  stepId: string,
  attempt: number,
  outcome: Outcome,
  { from, kept }: { from?: string; kept?: KeptFinding[] } = {},
): Event[] => {
  const ref = { batchId, stepId, attempt };
  const worktree = {
    repo: 'acme/web',
    path: `/work/${stepId}-${attempt}`,
    branch: `foedrum/b1/${stepId}-${attempt}`,
    commit: '0123456789abcdef0123456789abcdef01234567',
  };
  return [
    eventBuilders['step.scheduled']({
      ...ref,
      deadlineAt,
      ...(from === undefined ? {} : { route: { from, why: 'findings' } }),
    }),
    eventBuilders['step.started']({ ...ref, at, worktree }),
    eventBuilders['step.finished']({
      ...ref,
      at,
      outcome,
      ...(kept === undefined ? {} : { findings: { kept, more: 0 } }),
    }),
  ];
};
const unmet = (severity: 'major' | 'minor', why: string): KeptFinding => ({
  severity,
  why,
  introduced: true,
  unmet: 'missing',
});

describe('what a batch with a plan review leaves to do', () => {
  it('leaves the note before a major finding the planner answered, not the major one', () => {
    const batch = fold([
      eventBuilders['batch.ordered']({ batchId, order: { issue: 1 }, routeBy: deadlineAt }),
      recipeChosenBy.label({ batchId, recipe: 'kettle', reason: 'label', source: 'label' }),
      ...ran('plan', 1, planned()),
      ...ran('coverage', 1, asksChanges, {
        kept: [unmet('minor', 'schema: a note'), unmet('major', 'the checkout is built by none')],
      }),
      ...ran('plan', 2, planned({ disposition: 'fixed' }), { from: 'coverage' }),
    ]).batches.get(batchId);
    assert.deepStrictEqual(
      followOnsOf(batch ?? assert.fail('no batch')).map(({ asked }) => asked),
      ['schema: a note'],
    );
  });
});
