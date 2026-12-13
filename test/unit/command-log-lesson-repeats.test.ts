// The repeat setting of a command log decides whether the list a person is asked once its proofs
// ended is marked by them (ADR 1192h): every writer of the store gives it, so a proof ended by
// another writer than the driver asks the same list.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Question } from '../../src/schemas/step-outcome.ts';
import { eventBuilders } from '../helpers/events.ts';
import {
  at,
  CROP,
  cropEvents,
  PROVE,
  proofRecipes,
  READ,
  ruleQuestion,
  sourceEvents,
} from '../helpers/proof-store.ts';

describe('createCommandLog: the repeat setting of the list asked once its proofs ended (ADR 1192h)', () => {
  let store: EventStore;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    store.withTransaction((tx) => {
      for (const event of [...sourceEvents(), ...cropEvents()]) tx.append(event);
    });
  });
  afterEach(() => store.close());

  /** The question the batch sticks on once the one proof of the rule ended, by a log of `lessonRepeats`. */
  const asked = (lessonRepeats: number | undefined): Question => {
    const log = createCommandLog({ store, recipes: proofRecipes(), lessonRepeats });
    const now = new Date(at);
    const issue = (command: Parameters<typeof log.issue>[0]) =>
      assert.equal(log.issue(command, now).kind, 'accepted', JSON.stringify(command));
    issue({
      kind: 'finish',
      ...CROP,
      ending: { kind: 'needs_input', questions: [ruleQuestion()] },
    });
    issue({ kind: 'record', event: eventBuilders['step.started']({ ...PROVE, at }) });
    issue({
      kind: 'finish',
      ...PROVE,
      ending: { kind: 'succeeded', output: null },
      read: READ,
      handover: ['The proof never made that mistake'],
    });
    const [stuck] = store
      .eventsAfter(0)
      .map(({ event }) => event)
      .filter((event) => event.type === 'batch.stuck');
    assert.ok(stuck?.type === 'batch.stuck', JSON.stringify(stuck));
    assert.ok(stuck.reason.kind === 'needs_input', JSON.stringify(stuck.reason));
    const [question] = stuck.reason.questions;
    assert.ok(question !== undefined, JSON.stringify(stuck.reason));
    return question;
  };

  it('marks the rule by its proof and says a single run may be luck, with a setting of 1', () => {
    const question = asked(1);
    assert.match(question.options[0] ?? '', /proof: mistake gone/);
    assert.match(question.whyBlocking, /luck/);
  });

  it('asks the question as the crop made it with no setting', () => {
    const question = asked(undefined);
    assert.deepStrictEqual(question, ruleQuestion());
  });
});
