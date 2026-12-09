// A finding under `.claude/` of a Taster whose step has no findings route: the batch is
// Stuck for a person all the same, with the finding open and no round counted, and `ignore` goes on.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Context, Ending } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { answerFindings } from '../helpers/answer-findings.ts';
import {
  roundRef,
  scheduledAttempt,
  startedAttempt,
  succeededAttempt,
} from '../helpers/commit-round-events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { findingsStopEvents } from '../helpers/findings-stop.ts';
import { accepted, scheduledBy } from '../helpers/gauger-answer-stop.ts';
import { stored } from '../helpers/stored-finding.ts';

const tip = 'c'.repeat(40);
const at = '2026-10-15T12:00:00.000Z';

/** A recipe whose Taster sends its findings nowhere. */
const unrouted: Context = {
  now: new Date(at),
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({
    stout: fakeRecipe({ steps: ['implement', 'taste', 'tidy'], pullRequests: [] }),
  }),
};

const tasting: Event[] = [
  ...findingsStopEvents().slice(0, 2),
  scheduledAttempt('implement', 1),
  startedAttempt('implement', 1, tip),
  succeededAttempt('implement', 1, tip),
  scheduledAttempt('taste', 1),
  startedAttempt('taste', 1, tip),
];
const ending: Ending = {
  kind: 'blocked',
  blockerKind: 'findings',
  summary: 'The Taster asks for changes',
  findings: [
    {
      file: '.claude/rules/demo.md',
      line: 11,
      severity: 'minor',
      why: 'the page still names four Tasters',
      introduced: true,
      confidence: 0.9,
    },
  ],
};

describe('a finding under .claude/ at a Taster step with no findings route (ADR 1266)', () => {
  const stopped = [
    ...tasting,
    ...accepted(tasting, { kind: 'finish', ...roundRef('taste', 1), ending }, unrouted),
  ];

  it('stops the batch for a person with the finding open and no round counted', () => {
    const lane = fold(stopped).batches.get('b1')?.lane;
    assert.equal(lane?.kind, 'stuck');
    assert.ok(lane?.kind === 'stuck' && lane.options.includes('answer'));
    assert.deepStrictEqual(
      lane?.kind === 'stuck' && lane.reason.kind === 'blocked' && lane.reason.roundsOut,
      {
        rounds: 0,
        open: ending.kind === 'blocked' ? (ending.findings ?? []).map(stored) : [],
        more: 0,
      },
    );
  });

  it('goes on after the step when the person ignores it', () => {
    const answered = accepted(stopped, answerFindings([], [1]), unrouted);
    assert.deepStrictEqual(
      scheduledBy(answered).map(({ stepId }) => stepId),
      ['tidy'],
    );
  });
});
