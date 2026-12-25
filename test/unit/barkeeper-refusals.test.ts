// What the command log records when it refuses the Barkeeper a command of a kind it has no right
// of. On an in-memory event store: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { Command } from '../../src/engine/decide.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { append, BARKEEPER, because, eventsOf, schemaTakes } from '../helpers/barkeeper.ts';
import {
  failedStop,
  pushStop,
  QUESTION,
  questionsStop,
  replies,
  stopRecipes,
} from '../helpers/barkeeper-stops.ts';
import {
  commandRefusedEvent,
  eventBuilders,
  recipeChosenBy,
  rightGrantedEvent,
  rightRevokedEvent,
} from '../helpers/events.ts';

const now = new Date('2026-10-15T12:00:00.000Z');
const who = { by: 'ada', via: BARKEEPER, ...because } as const;
const of = { batchId: 'b1', ...who } as const;
const retry: Command = { kind: 'retry', ...of };

const storeOf = (events: readonly Event[]): EventStore => {
  const store = openSqliteEventStore(':memory:');
  append(store, events);
  return store;
};

/** What `command` adds to `store`, through a command log of its own as each `foedrum` has. */
const refused = (store: EventStore, command: Command): Event[] => {
  const before = eventsOf(store).length;
  const decision = createCommandLog({ store, recipes: stopRecipes }).issue(command, now);
  assert.equal(decision.kind, 'refused');
  return eventsOf(store).slice(before);
};

const typesOf = (events: readonly Event[]): string[] => events.map(({ type }) => type);

describe('the record of a refusal of the Barkeeper', () => {
  it("adds one event with the kind, the command's name, the batch and the time, and none of the typed words", () => {
    const store = storeOf(questionsStop());
    const added = refused(store, {
      kind: 'answer',
      ...of,
      answers: [{ q: QUESTION, answer: 'zqx-typed-answer' }],
      note: 'zqx-typed-note',
      ...{ barkeeperReason: 'zqx-typed-reason' },
    });
    assert.deepEqual(added, [
      commandRefusedEvent({
        kind: 'questions',
        command: 'answer',
        batchId: 'b1',
        by: 'ada',
        at: now.toISOString(),
      }),
    ]);
    assert.doesNotMatch(JSON.stringify(added), /zqx/);
  });

  it('adds no second event for the same refusal with no right changed since', () => {
    const store = storeOf(failedStop());
    assert.deepEqual(typesOf(refused(store, retry)), ['command.refused']);
    assert.deepEqual(refused(store, retry), []);
  });

  it('records the same refusal again after a grant', () => {
    const store = storeOf(failedStop());
    refused(store, retry);
    append(store, [rightGrantedEvent({ kind: 'plan' })]);
    assert.deepEqual(typesOf(refused(store, retry)), ['command.refused']);
  });

  it('records the same refusal again after a revoke', () => {
    const store = storeOf([...failedStop(), rightGrantedEvent({ kind: 'plan' })]);
    refused(store, retry);
    append(store, [rightRevokedEvent({ kind: 'plan' })]);
    assert.deepEqual(typesOf(refused(store, retry)), ['command.refused']);
  });

  it('records the same command refused at another batch', () => {
    const at = now.toISOString();
    const attempt = { batchId: 'b2', stepId: 'plan', attempt: 1 };
    const store = storeOf([
      ...failedStop(),
      eventBuilders['batch.ordered']({ batchId: 'b2', order: { issue: 101 }, routeBy: at }),
      recipeChosenBy.label({ batchId: 'b2', recipe: 'asks', reason: 'label' }),
      eventBuilders['step.scheduled']({ ...attempt, deadlineAt: at }),
      eventBuilders['step.started']({ ...attempt, at }),
      eventBuilders['batch.stuck']({
        batchId: 'b2',
        reason: { kind: 'attempts_exhausted', stepId: 'plan', attempts: 2, lastReason: 'red' },
        options: ['retry', 'cancel'],
      }),
    ]);
    refused(store, retry);
    const added = refused(store, { kind: 'retry', batchId: 'b2', ...who });
    assert.deepEqual(
      added.map((event) => 'batchId' in event && event.batchId),
      ['b2'],
    );
  });

  it('records another command of the same kind refused at the same batch', () => {
    const store = storeOf(pushStop());
    refused(store, { kind: 'cancel', ...of });
    const added = refused(store, { kind: 'answer', ...of, ...replies.pushStop });
    assert.deepEqual(typesOf(added), ['command.refused']);
  });

  it('records the same command of another kind refused at the same batch', () => {
    const store = storeOf(questionsStop());
    refused(store, { kind: 'answer', ...of, ...replies.questions });
    append(store, [
      eventBuilders['batch.stuck']({
        batchId: 'b1',
        reason: { kind: 'guest_brief', stepId: 'plan' },
        options: ['answer', 'cancel'],
      }),
    ]);
    const added = refused(store, { kind: 'answer', ...of, ...replies.brief });
    assert.deepEqual(typesOf(added), ['command.refused']);
  });

  it("keeps the note a person's answer gave for the batch's next attempt", () => {
    const note = 'keep the cache in one file';
    const events = [
      ...questionsStop(),
      // The answer is in and its attempt not yet scheduled, so the note still waits.
      eventBuilders['batch.resumed']({ batchId: 'b1', action: 'answer', note }),
      commandRefusedEvent(),
    ];
    schemaTakes(events);
    assert.deepEqual(fold(events).batches.get('b1')?.answerNote, { note });
  });

  it('names no batch in the refusal of a pause', () => {
    const store = storeOf(failedStop());
    const added = refused(store, { kind: 'pause', ...who });
    assert.deepEqual(typesOf(added), ['command.refused']);
    assert.equal(
      added.some((event) => 'batchId' in event),
      false,
    );
  });
});
