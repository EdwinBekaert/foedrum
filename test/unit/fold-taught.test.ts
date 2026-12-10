// What the fold keeps of a person's answers and commands for the `learnings` input (ADR 0908d), and
// what it leaves out: a choice no question waited for, a reminder of a stop, an answer to no list.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { learningsInput, lessonFactsOf } from '../../src/engine/learnings.ts';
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

  it('keeps no sign for a replayed answer that has askedBy and no suggested', () => {
    // An answer recorded before `suggested` existed: the question's step, but no recommendation.
    const answered = recipeChosenBy.human({
      recipe: 'deep-brew',
      askedBy: 'innkeeper',
    });
    const state = fold([ordered, recipeChosenBy.label({ recipe: 'pint' }), answered]);
    assert.equal(state.batches.get('b1')?.taught, undefined);
    assert.equal(state.batches.get('b1')?.recipe?.name, 'deep-brew');
  });

  it('marks no batch as signed for a replayed answer that has askedBy and no suggested', () => {
    const answered = recipeChosenBy.human({ recipe: 'deep-brew', askedBy: 'innkeeper' });
    const state = fold([ordered, recipeChosenBy.label({ recipe: 'pint' }), answered]);
    assert.deepEqual(lessonFactsOf(state).batches, [{ id: 'b1', signed: false }]);
  });

  it('writes the recipe-command line of a command in the learnings input, not of a replayed answer', () => {
    const state = fold([
      ordered,
      recipeChosenBy.label({ recipe: 'pint' }),
      recipeChosenBy.human({ recipe: 'deep-brew', askedBy: 'innkeeper' }),
      eventBuilders['batch.ordered']({ batchId: 'b2', order: { issue: 2 }, routeBy: at }),
      recipeChosenBy.label({ batchId: 'b2', recipe: 'pint' }),
      recipeChosenBy.human({ batchId: 'b2', recipe: 'deep-brew' }),
    ]);
    const lines = learningsInput(state, [])
      .text.split('\n')
      .filter((line) => line.includes('sign:'));
    assert.deepEqual(lines, [
      'b2 sign: a person changed the recipe pint to deep-brew with the recipe command',
    ]);
  });

  it('keeps no sign for a recipe command that names the recipe the batch already has', () => {
    const restart = recipeChosenBy.human({ recipe: 'pint' });
    assert.equal(taughtBy([ordered, recipeChosenBy.label({ recipe: 'pint' }), restart]), undefined);
  });

  it('keeps only the change of a recipe command when a restart on the same recipe follows it', () => {
    const events = [
      ordered,
      recipeChosenBy.label({ recipe: 'pint' }),
      recipeChosenBy.human({ recipe: 'deep-brew' }),
      recipeChosenBy.human({ recipe: 'deep-brew' }),
    ];
    assert.deepEqual(taughtBy(events), [
      { kind: 'recipe-command', recipe: 'deep-brew', was: 'pint' },
    ]);
  });

  it('keeps the sign of a recipe command that follows a replayed answer', () => {
    // The command has no askedBy of its own, though the batch's recipe keeps the answer's.
    const events = [
      ordered,
      recipeChosenBy.label({ recipe: 'pint' }),
      recipeChosenBy.human({ recipe: 'deep-brew', askedBy: 'innkeeper' }),
      recipeChosenBy.human({ recipe: 'stout' }),
    ];
    assert.deepEqual(taughtBy(events), [
      { kind: 'recipe-command', recipe: 'stout', was: 'deep-brew' },
    ]);
  });

  it('keeps a sign for a recipe command that changes the recipe the batch has', () => {
    const command = recipeChosenBy.human({ recipe: 'deep-brew' });
    assert.deepEqual(taughtBy([ordered, recipeChosenBy.label({ recipe: 'pint' }), command]), [
      { kind: 'recipe-command', recipe: 'deep-brew', was: 'pint' },
    ]);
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
