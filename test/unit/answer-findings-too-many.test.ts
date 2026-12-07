// What a person is told who answers a findings stop that lists only some of its open findings:
// why it offers no answer, and what to type instead. The decider and the guard before append
// refuse an answer the stop does not offer, and both say it so. Pure.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { admit } from '../../src/engine/admit.ts';
import { type Command, type Context, decide, stuckOptions } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { type Event, MOST_OPEN_FINDINGS, type StuckReason } from '../../src/schemas/events.ts';
import { answerFindings } from '../helpers/answer-findings.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { findingsStopEvents, findingsStopReason, noDeadline } from '../helpers/findings-stop.ts';

const at = '2026-10-15T12:00:00.000Z';
const context: Context = {
  now: new Date(at),
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({
    stout: fakeRecipe({
      steps: ['implement', 'taste', 'tidy'],
      routes: { taste: { findings: 'implement' } },
      maxRounds: 1,
      pullRequests: [],
    }),
  }),
};

/** Three findings past the ones the stop lists. */
const unlisted = 3;
const total = MOST_OPEN_FINDINGS + unlisted;

/** The stop of the helper once it lists only the first findings of `total`, with the options it offers. */
const cutStop = (): Event[] => {
  const events = findingsStopEvents({ at });
  const reason: StuckReason = {
    ...findingsStopReason(),
    roundsOut: {
      rounds: 1,
      open: Array.from({ length: MOST_OPEN_FINDINGS }, (_, n) => ({
        ...noDeadline,
        why: `the poll ${n + 1} has no deadline`,
      })),
      more: unlisted,
    },
  };
  return [
    ...events.slice(0, -1),
    eventBuilders['batch.stuck']({
      at,
      batchId: 'b1',
      reason,
      options: stuckOptions(reason),
      remindAt: at,
    }),
  ];
};

const refusalOf = (events: readonly Event[], command: Command): string => {
  const decision = decide(fold(events), command, context);
  assert.equal(decision.kind, 'refused', JSON.stringify(decision));
  return decision.kind === 'refused' ? decision.reason : '';
};

describe('an answer to a stop that lists only some of its open findings (ADR 0491)', () => {
  it('is refused by the decider with why the stop offers no answer', () => {
    const reason = refusalOf(cutStop(), answerFindings([1], [2, 3]));
    assert.match(reason, new RegExp(`${total} open findings`), reason);
  });

  it('is refused by the decider with the commands to type instead', () => {
    const reason = refusalOf(cutStop(), answerFindings([1], [2, 3]));
    assert.match(reason, /foedrum skip 100\b/, reason);
    assert.match(reason, /foedrum rewind 100\b/, reason);
  });

  it('is refused by the guard before append with why the stop offers no answer', () => {
    const resumed = eventBuilders['batch.resumed']({
      batchId: 'b1',
      by: 'octocat',
      via: 'comment',
      action: 'answer',
      findings: { fix: [1], ignore: [2, 3] },
    });
    const decision = admit(fold(cutStop()), [resumed]);
    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
    const reason = decision.kind === 'refused' ? decision.reason : '';
    assert.match(reason, new RegExp(`${total} open findings`), reason);
    assert.match(reason, /foedrum (skip|rewind) 100\b/, reason);
  });
});

describe('an answer to a stop that offers none for another reason (regression tests)', () => {
  const exhausted = (): Event[] => {
    const events = findingsStopEvents({ at });
    return [
      ...events.slice(0, -1),
      eventBuilders['batch.stuck']({
        at,
        batchId: 'b1',
        reason: { kind: 'attempts_exhausted', stepId: 'taste', attempts: 2, lastReason: 'broke' },
        options: ['retry', 'cancel'],
        remindAt: at,
      }),
    ];
  };

  it('is refused by the decider as one the batch does not offer', () => {
    assert.equal(
      refusalOf(exhausted(), answerFindings([1], [2])),
      'batch b1 does not offer answer',
    );
  });

  it('is refused by the guard before append as one the batch does not offer', () => {
    const resumed = eventBuilders['batch.resumed']({
      batchId: 'b1',
      by: 'octocat',
      via: 'comment',
      action: 'answer',
      findings: { fix: [1], ignore: [2] },
    });
    const decision = admit(fold(exhausted()), [resumed]);
    assert.deepStrictEqual(decision, {
      kind: 'refused',
      reason: 'event 0 (batch.resumed): batch b1 does not offer answer',
    });
  });
});

describe('another option a stop that lists only some of its open findings does not offer (ADR 0491)', () => {
  // The stop of `cutStop` as recorded with no skip among its options.
  const withoutSkip = (): Event[] =>
    cutStop().map((event) =>
      event.type === 'batch.stuck' ? { ...event, options: ['retry', 'cancel'] } : event,
    );

  it('is refused by the guard before append as one the batch does not offer, with no answer text', () => {
    const resumed = eventBuilders['batch.resumed']({
      batchId: 'b1',
      by: 'octocat',
      via: 'comment',
      action: 'skip',
    });
    assert.deepStrictEqual(admit(fold(withoutSkip()), [resumed]), {
      kind: 'refused',
      reason: 'event 0 (batch.resumed): batch b1 does not offer skip',
    });
  });
});
