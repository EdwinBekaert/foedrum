// The edges of `foedrum answer --note` and of the lines that name the form of an answer (ADR 0469,
// ADR 0908a, amended): where a note is refused because no brewer reads it, the forms of each stop,
// what a missing answer says when the stop cannot be read, and the notes of two rounds of answers.
// Through decide, runCli with an in-memory event store, and the fold; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { answersOf } from '../../src/brewers/attempt-notes.ts';
import { runCli } from '../../src/cli/run.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import { ORDER_CHANGED_QUESTION } from '../../src/engine/order-changes.ts';
import { PUSH_REFUSED_QUESTION } from '../../src/engine/push-refused.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { answerFormsOf } from '../../src/engine/stuck-text.ts';
import type { Event, StuckReason } from '../../src/schemas/events.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { stuckAtEvents } from '../helpers/stuck-events.ts';

const at = '2026-10-15T12:00:00.000Z';
const note = 'Say so in the help, and keep the flag off by default';
const tip = 'c'.repeat(40);
const recipes = fakeRecipes({
  pint: fakeRecipe({ steps: ['plan', 'implement'] }),
  choose: fakeRecipe({ steps: ['pick', 'act'], chooses: ['pick'] }),
});
const context: Context = { now: new Date(at), reminderMs: 48 * hour, routingMs: hour, recipes };

const changedOrder: StuckReason = {
  kind: 'order_changed',
  stepId: 'plan',
  changes: [{ what: 'body', by: 'stranger', at }],
  more: 0,
  upTo: at,
};
const refusedPush: StuckReason = {
  kind: 'push_refused',
  stepId: 'plan',
  commit: tip,
  findings: [{ commit: tip, place: 'notes/aws.txt', line: 3, kind: 'AWS access key id' }],
  more: 0,
};
const recipeQuestion = {
  q: 'Which recipe brews this?',
  options: ['pint'],
  recommended: 'pint',
  whyBlocking: 'the order names none',
};

describe('decide answer: a note where no brewer reads the answer (ADR 0908a)', () => {
  const answered = (events: Event[], answers: { q: string; answer: string }[], text?: string) => {
    const command: Command = {
      kind: 'answer',
      batchId: '100-1',
      by: 'octocat',
      via: 'terminal',
      answers,
      ...(text === undefined ? {} : { note: text }),
    };
    return decide(fold(events), command, context);
  };
  const stops: [string, Event[], { q: string; answer: string }[]][] = [
    [
      'a changed order',
      stuckAtEvents('pint', changedOrder),
      [{ q: ORDER_CHANGED_QUESTION, answer: 'stop' }],
    ],
    [
      'a refused push',
      stuckAtEvents('pint', refusedPush),
      [{ q: PUSH_REFUSED_QUESTION, answer: 'stop' }],
    ],
    [
      'a recipe choice',
      stuckAtEvents('choose', { kind: 'needs_input', stepId: 'pick', questions: [recipeQuestion] }),
      [{ q: recipeQuestion.q, answer: 'pint' }],
    ],
  ];
  for (const [what, events, answers] of stops) {
    it(`refuses a note with the answer to ${what}, and takes the answer without one`, () => {
      assert.equal(answered(events, answers).kind, 'accepted');
      const decision = answered(events, answers, note);
      assert.equal(decision.kind, 'refused', JSON.stringify(decision));
      assert.match(
        decision.kind === 'refused' ? decision.reason : '',
        /^batch 100-1 takes no --note/,
      );
    });
  }
});

describe('answerFormsOf: the forms of an answer at each stop', () => {
  it('names continue and stop for a changed order, and allow with a reason and stop for a refused push', () => {
    assert.deepEqual(answerFormsOf(changedOrder), ['continue', 'stop']);
    assert.deepEqual(answerFormsOf(refusedPush), ['allow "..."', 'stop']);
  });

  it('names no form for a stop that takes no typed answer', () => {
    assert.deepEqual(
      answerFormsOf({ kind: 'stopped', stepId: 'plan', by: 'a person', via: 'terminal' }),
      [],
    );
  });
});

describe('foedrum answer: what a missing or a wrong answer says of the stop of a batch', () => {
  const storeOf = (events: Event[]): EventStore => {
    const store = openSqliteEventStore(':memory:');
    store.withTransaction((tx) => {
      for (const event of events) tx.append(event);
    });
    return store;
  };
  const run = (store: EventStore | undefined, argv: string[], closed: { count: number }) =>
    runCli(
      argv,
      storeCliContext(store ?? openSqliteEventStore(':memory:'), recipes, {
        openStore: () =>
          store === undefined
            ? undefined
            : {
                ...store,
                close: () => {
                  closed.count += 1;
                },
              },
      }),
    );
  const plain = { exitCode: 2, stdout: '', stderr: 'foedrum answer: missing <answers>\n' };

  it('shows the lines of a changed order, and refuses a second word with them', async () => {
    const store = storeOf(stuckAtEvents('pint', changedOrder));
    const closed = { count: 0 };
    const lines = 'foedrum answer 100 continue or foedrum answer 100 stop';
    const missing = await run(store, ['answer', '100'], closed);
    assert.equal(missing.stderr, `foedrum answer: missing <answers>; type ${lines}\n`);
    const before = store.lastEventId();
    const twice = await run(store, ['answer', '100', 'continue', 'stop'], closed);
    assert.equal(
      twice.stderr,
      `foedrum answer: #100 asked 1 question; give one answer to each, in order: ${lines}\n`,
    );
    assert.equal(store.lastEventId(), before);
    assert.equal(closed.count, 1, 'the hint closed the store it opened');
    store.close();
  });

  it('says only what is missing when the batch has no stop that takes an answer', async () => {
    const store = storeOf([
      ...stuckAtEvents(
        'pint',
        { kind: 'stopped', stepId: 'plan', by: 'a person', via: 'terminal' },
        ['retry', 'cancel'],
      ),
      eventBuilders['batch.ordered']({ batchId: '101-1', order: { issue: 101 }, routeBy: at }),
    ]);
    const closed = { count: 0 };
    for (const named of ['100', '101', '99', '#0']) {
      assert.deepStrictEqual(await run(store, ['answer', named], closed), plain, named);
    }
    assert.equal(closed.count, 4, 'every hint closed the store it opened');
    store.close();
  });

  it('says only what is missing when there is no event store', async () => {
    assert.deepStrictEqual(await run(undefined, ['answer', '100'], { count: 0 }), plain);
  });

  it('says only what is missing when the event log is one the fold rejects, and closes the store', async () => {
    // An attempt that was never scheduled starts.
    const store = storeOf([
      eventBuilders['batch.ordered']({ batchId: '100-1', order: { issue: 100 } }),
      eventBuilders['step.started']({ batchId: '100-1', stepId: 'plan' }),
    ]);
    const closed = { count: 0 };
    assert.deepStrictEqual(await run(store, ['answer', '100'], closed), plain);
    assert.equal(closed.count, 1);
    store.close();
  });

  it('does not hide a store that cannot be read, and closes it', async () => {
    const store = storeOf([]);
    const closed = { count: 0 };
    const unreadable = new Error('disk I/O error');
    const result = runCli(
      ['answer', '100'],
      storeCliContext(store, recipes, {
        openStore: () => ({
          ...store,
          eventsAfter: () => {
            throw unreadable;
          },
          close: () => {
            closed.count += 1;
          },
        }),
      }),
    );
    await assert.rejects(result, unreadable);
    assert.equal(closed.count, 1);
    store.close();
  });
});

describe('answersOf: the notes of two rounds of answers (ADR 0908a)', () => {
  const ref = { batchId: '12-1', stepId: 'plan' };
  const round = (attempt: number, answer: string, text: string): Event[] => [
    eventBuilders['input.received']({
      ...ref,
      by: 'octocat',
      via: 'terminal',
      answers: [{ q: `Question ${attempt}?`, answer }],
    }),
    eventBuilders['batch.resumed']({
      batchId: '12-1',
      by: 'octocat',
      via: 'terminal',
      action: 'answer',
      note: text,
    }),
    eventBuilders['step.scheduled']({
      ...ref,
      attempt: attempt + 1,
      deadlineAt: at,
      answered: true,
    }),
    eventBuilders['step.started']({ ...ref, attempt: attempt + 1, at }),
  ];
  const batch = fold([
    eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: at }),
    recipeChosenBy.label({ batchId: '12-1', recipe: 'pint', reason: 'label' }),
    eventBuilders['step.scheduled']({ ...ref, attempt: 1, deadlineAt: at }),
    eventBuilders['step.started']({ ...ref, attempt: 1, at }),
    ...round(1, 'yes', 'First, the flag'),
    ...round(2, 'no', 'Then, the help'),
  ]).batches.get('12-1');
  assert.ok(batch !== undefined);
  const first = "Q: Question 1?\nA: yes\n\nA person's note with these answers:\nFirst, the flag";
  const second = "Q: Question 2?\nA: no\n\nA person's note with these answers:\nThen, the help";

  it('gives a fresh attempt every round, each answer followed by its own note', () => {
    assert.equal(answersOf(batch, 'plan')?.text, `${first}\n\n${second}`);
  });

  it('gives a resumed attempt the latest round and its note alone', () => {
    assert.equal(answersOf(batch, 'plan', 'latest')?.text, second);
  });
});
