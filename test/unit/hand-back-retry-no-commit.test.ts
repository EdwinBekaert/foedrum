// A retry that follows a guard hand-over may end done with no commit, whichever brewer it is:
// the Gauger's round in between committed the lines it keeps, so it has nothing left to change. Each
// condition of the hand-back rejects on its own. The limits are the plan's real ones on the default
// deep-brew recipe.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Event, ScheduleRoute } from '../../src/schemas/events.ts';
import {
  failedBrewerAttempt,
  guardRefusedAttempt,
  retriedAttempt,
  scheduledAttempt,
  startedAttempt,
  succeededAttempt,
  succeededWithOutput,
} from '../helpers/commit-round-events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { inOrder } from '../helpers/round-batch.ts';
import { recipeBrewers, stepLimits } from '../helpers/step-limits.ts';

const START = 'c'.repeat(40);
const TIP = 'a'.repeat(40);
const tasteRoute: ScheduleRoute = { from: 'taste', why: 'findings' };

const head: Event[] = [
  eventBuilders['batch.ordered']({
    batchId: 'b1',
    order: { issue: 100 },
    routeBy: '2026-12-31T00:00:00.000Z',
  }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'deep-brew', reason: 'a shared path' }),
];

/** The Gauger's round sent by the refusal of `stepId`, which ended as `finish` says. */
const gaugerRound = (stepId: string, finish: Event): Event[] => [
  scheduledAttempt('gauge', 1, { from: stepId, why: 'failed' }),
  startedAttempt('gauge', 1, START),
  finish,
];

const committed = succeededWithOutput('gauge', 1, TIP, {
  status: 'done',
  summary: 'Moved two calls',
});

/** `stepId`'s first attempt refused by the guard, then `between`, then its retry started. */
const retryAfter = (stepId: string, between: Event[], route?: ScheduleRoute): Event[] => [
  ...head,
  scheduledAttempt(stepId, 1, route),
  startedAttempt(stepId, 1, START),
  guardRefusedAttempt(stepId, 1),
  ...between,
  retriedAttempt(stepId, 2),
  startedAttempt(stepId, 2, TIP),
];

const afterCommitted = (events: Event[], stepId: string) =>
  stepLimits(inOrder(events), stepId, 2).afterCommittedRound === true;

describe('the Blender after a guard hand-over (ADR 1683)', () => {
  it('is told to keep the Gauger’s lines and that nothing left to change is a valid end', () => {
    const found = recipeBrewers.find('deep-brew', 'blend');
    assert.ok(found !== undefined);
    assert.ok(found.brewer.version > 4, String(found.brewer.version));
    assert.match(found.instructions, /Gauger's round took over/);
    assert.match(found.instructions, /never put the old lines back/);
    assert.match(found.instructions, /nothing left to change is a valid end/i);
  });
});

describe('the limits of a retry after a guard hand-over (ADR 1683)', () => {
  it('let the Blender end done with no commit, as its merge was concluded by the Gauger', () => {
    assert.equal(
      afterCommitted(retryAfter('blend', gaugerRound('blend', committed)), 'blend'),
      true,
    );
  });

  it('let the Cellarman end done with no commit, though the retry carries a route', () => {
    const events = retryAfter('implement', gaugerRound('implement', committed), tasteRoute);
    assert.equal(afterCommitted(events, 'implement'), true);
  });

  it('do not, when the Gauger round made no commit', () => {
    const events = retryAfter('blend', gaugerRound('blend', succeededAttempt('gauge', 1, START)));
    assert.equal(afterCommitted(events, 'blend'), false);
  });

  it('do not, for a retry no Gauger round came between', () => {
    assert.equal(afterCommitted(retryAfter('blend', []), 'blend'), false);
  });

  it('do not, for a retry of an attempt that failed for another reason', () => {
    const events = [
      ...head,
      scheduledAttempt('blend', 1),
      startedAttempt('blend', 1, START),
      failedBrewerAttempt('blend', 1),
      ...gaugerRound('blend', committed),
      retriedAttempt('blend', 2),
      startedAttempt('blend', 2, TIP),
    ];
    assert.equal(afterCommitted(events, 'blend'), false);
  });
});
