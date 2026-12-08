// What the fold keeps of a person's answers and commands for the `learnings` input (ADR 0908d), and
// what it leaves out: a choice no question waited for, a reminder of a stop, an answer to no list.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { learningsInput } from '../../src/engine/learnings.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { findingsStopEvents, findingsStopReason } from '../helpers/findings-stop.ts';

const at = '2026-10-15T12:00:00.000Z';
const ordered = eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 1 }, routeBy: at });
const stuckAgain = (): Event =>
  eventBuilders['batch.stuck']({
    batchId: 'b1',
    reason: findingsStopReason(),
    options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
    remindAt: at,
    at,
  });

const taughtBy = (events: readonly Event[]) => fold([...events]).batches.get('b1')?.taught;

describe('what the fold keeps as taught', () => {
  it('keeps no sign for a recipe command on a batch that had no recipe', () => {
    assert.equal(taughtBy([ordered, recipeChosenBy.human({ recipe: 'stout' })]), undefined);
  });

  it('keeps no sign for an answer that differs from the suggestion when no question waits', () => {
    const answered = recipeChosenBy.human({
      recipe: 'stout',
      askedBy: 'innkeeper',
      suggested: 'nip',
    });
    assert.equal(taughtBy([ordered, recipeChosenBy.label(), answered]), undefined);
  });

  it('keeps no list for an answer with accepted numbers when no question waits', () => {
    const answered = eventBuilders['batch.resumed']({
      batchId: 'b1',
      action: 'answer',
      accepted: [1],
    });
    assert.equal(taughtBy([ordered, answered]), undefined);
  });

  it('keeps a rounds-out Stuck once for its reminders, and again after a retry', () => {
    const events = findingsStopEvents({ batchId: 'b1' });
    const kept = (more: Event[]) => taughtBy([...events, ...more])?.map(({ kind }) => kind);
    assert.deepEqual(kept([stuckAgain()]), ['rounds-out']);
    const retried = eventBuilders['batch.resumed']({ batchId: 'b1', action: 'retry' });
    assert.deepEqual(kept([retried, stuckAgain()]), ['rounds-out', 'rounds-out']);
  });
});

describe('learningsInput: model text stays on its line', () => {
  it('writes a finding whose why holds line breaks on one line', () => {
    const stuck = findingsStopReason();
    stuck.roundsOut = {
      rounds: 1,
      open: [
        {
          severity: 'major',
          why: 'the poll\nhas no deadline and no cap at all',
          introduced: true,
          confidence: 0.9,
        },
      ],
      more: 0,
    };
    const events: Event[] = [
      ordered,
      eventBuilders['batch.stuck']({
        batchId: 'b1',
        reason: stuck,
        options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
        remindAt: at,
        at,
      }),
    ];
    const { text } = learningsInput(fold(events), []);
    assert.ok(text.includes('major: the poll has no deadline and no cap at all'), text);
  });
});
