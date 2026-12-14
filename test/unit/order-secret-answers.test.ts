// The stop of a claimed issue that holds what looks like a secret, in decide and in `foedrum answer`:
// the command that parks the batch on `sanitize`, and the answers continue, keep and stop; a wrong
// word, another question and a note are refused with the lines to type. Through decide, runCli with an
// in-memory event store, and the fold; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import { ORDER_SECRET_QUESTION } from '../../src/engine/order-secrets.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { answerFormsOf } from '../../src/engine/stuck-text.ts';
import type { Event, OrderSecret, StuckReason } from '../../src/schemas/events.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { checkedAt, commentPart, finding, issuePart, minute } from '../helpers/order-secrets.ts';
import { stuckAtEvents } from '../helpers/stuck-events.ts';

const at = '2026-10-15T12:00:00.000Z';
const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['plan', 'implement'] }) });
const context: Context = { now: new Date(at), reminderMs: 48 * hour, routingMs: hour, recipes };
const batchId = '100-1';
const found: OrderSecret[] = [
  finding(issuePart, 3, 'GitHub token', minute(1), 'alice'),
  finding(issuePart, 5, 'AWS access key id', minute(1), 'alice'),
  finding(commentPart(501), 1, 'private key', minute(4), 'mallory'),
];
const sanitize: StuckReason = { kind: 'sanitize', stepId: 'plan', found, more: 0 };
const typed = (word: string) => `foedrum answer 100 ${word}`;
const lines = `${typed('continue')} or ${typed('keep')} or ${typed('stop')}`;
const typedLines =
  /foedrum answer \S+ continue or foedrum answer \S+ keep or foedrum answer \S+ stop/;

/** The batch of issue 100 with its first attempt scheduled and not started: the gate's moment. */
const scheduled = (): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order: { issue: 100 }, routeBy: at }),
  recipeChosenBy.label({ batchId, recipe: 'pint', reason: 'label' }),
  eventBuilders['step.scheduled']({ batchId, stepId: 'plan', attempt: 1, deadlineAt: at }),
];

describe('decide sanitize: the secret scan parks the attempt it ran before', () => {
  const command = (more: Partial<Extract<Command, { kind: 'sanitize' }>> = {}): Command => ({
    kind: 'sanitize',
    batchId,
    stepId: 'plan',
    attempt: 1,
    found,
    more: 2,
    ...more,
  });

  it('sticks the batch with what the scan found and how many more, offering the answer and the cancel', () => {
    const decision = decide(fold(scheduled()), command(), context);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    const [stuck] = decision.kind === 'accepted' ? decision.events : [];
    assert.ok(stuck?.type === 'batch.stuck');
    assert.deepStrictEqual(stuck.reason, { kind: 'sanitize', stepId: 'plan', found, more: 2 });
    assert.deepStrictEqual(stuck.options, ['answer', 'cancel']);
  });

  it('refuses an attempt that has started: its brewer read the issue already', () => {
    const events = [
      ...scheduled(),
      eventBuilders['step.started']({ batchId, stepId: 'plan', attempt: 1, at }),
    ];
    const decision = decide(fold(events), command(), context);
    assert.equal(decision.kind, 'refused');
    assert.match(decision.kind === 'refused' ? decision.reason : '', /has started/);
  });

  it('refuses an attempt that is not the latest of its step', () => {
    const decision = decide(fold(scheduled()), command({ attempt: 2 }), context);
    assert.equal(decision.kind, 'refused');
    assert.match(
      decision.kind === 'refused' ? decision.reason : '',
      /is not the latest of its step/,
    );
  });

  it('refuses a batch that is not brewing', () => {
    const decision = decide(fold(stuckAtEvents('pint', sanitize)), command(), context);
    assert.equal(decision.kind, 'refused');
  });
});

describe('decide answer: the three answers to a stop on a secret', () => {
  const answered = (word: string, more: Partial<Extract<Command, { kind: 'answer' }>> = {}) =>
    decide(
      fold(stuckAtEvents('pint', sanitize)),
      {
        kind: 'answer',
        batchId,
        by: 'octocat',
        via: 'terminal',
        answers: [{ q: ORDER_SECRET_QUESTION, answer: word }],
        ...more,
      },
      context,
    );
  const typesOf = (word: string): string[] => {
    const decision = answered(word);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    return decision.kind === 'accepted' ? decision.events.map(({ type }) => type) : [];
  };

  it('names continue, keep and stop as the words to type', () => {
    assert.deepStrictEqual(answerFormsOf(sanitize), ['continue', 'keep', 'stop']);
  });

  it('continue schedules the step as it was scheduled and records nothing as checked: the scan runs again before the attempt', () => {
    const types = typesOf('continue');
    assert.deepStrictEqual(types.slice(0, 2), ['batch.resumed', 'step.scheduled']);
    for (const type of ['order.kept', 'order.checked', 'order.approved', 'batch.cancelled']) {
      assert.ok(!types.includes(type), `${type} in ${types.join(', ')}`);
    }
  });

  it('keep records the parts it showed as checked as they stood, each once, by whom and from where, and then schedules the step', () => {
    const decision = answered('keep');
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    const events = decision.kind === 'accepted' ? decision.events : [];
    assert.deepStrictEqual(events[0], {
      type: 'order.kept',
      batchId,
      parts: [checkedAt(issuePart, minute(1)), checkedAt(commentPart(501), minute(4))],
      by: 'octocat',
      via: 'terminal',
    });
    assert.deepStrictEqual(
      events.slice(1, 3).map(({ type }) => type),
      ['batch.resumed', 'step.scheduled'],
    );
  });

  it('stop ends the batch as a cancel does', () => {
    const decision = answered('stop');
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    const events = decision.kind === 'accepted' ? decision.events : [];
    assert.deepStrictEqual(events, [
      eventBuilders['batch.cancelled']({
        batchId,
        by: 'octocat',
        via: 'terminal',
        at: events[0]?.type === 'batch.cancelled' ? events[0].at : '',
      }),
    ]);
  });

  it('refuses any other word, naming it and the lines to type', () => {
    const decision = answered('burn');
    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
    const reason = decision.kind === 'refused' ? decision.reason : '';
    assert.match(reason, /not "burn"/);
    assert.match(reason, typedLines);
  });

  it('refuses another question and a second answer', () => {
    const other = answered('keep', { answers: [{ q: 'Keep the old endpoint?', answer: 'keep' }] });
    assert.equal(other.kind, 'refused');
    const twice = answered('keep', {
      answers: [
        { q: ORDER_SECRET_QUESTION, answer: 'keep' },
        { q: ORDER_SECRET_QUESTION, answer: 'stop' },
      ],
    });
    assert.equal(twice.kind, 'refused');
  });

  it('refuses a note, since no brewer reads the answer, and names the lines to type', () => {
    const decision = answered('continue', { note: 'It was fake' });
    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
    const reason = decision.kind === 'refused' ? decision.reason : '';
    assert.match(reason, /^batch 100-1 takes no --note/);
    assert.match(reason, new RegExp(`; type ${typedLines.source}$`));
  });
});

describe('foedrum answer at a stop on a secret', () => {
  const storeOf = (events: Event[]): EventStore => {
    const store = openSqliteEventStore(':memory:');
    store.withTransaction((tx) => {
      for (const event of events) tx.append(event);
    });
    return store;
  };
  const run = (store: EventStore, argv: string[]) => runCli(argv, storeCliContext(store, recipes));

  it('shows the three lines to type when the answer is missing, and refuses a wrong word with them', async () => {
    const store = storeOf(stuckAtEvents('pint', sanitize));
    const missing = await run(store, ['answer', '100']);
    assert.equal(missing.stderr, `foedrum answer: missing <answers>; type ${lines}\n`);
    const before = store.lastEventId();
    const wrong = await run(store, ['answer', '100', 'burn']);
    assert.notEqual(wrong.exitCode, 0);
    assert.ok(wrong.stderr.includes(lines), wrong.stderr);
    assert.equal(store.lastEventId(), before);
    store.close();
  });

  it('lists the three lines, as for any other stop, when no issue is named', async () => {
    const store = storeOf(stuckAtEvents('pint', sanitize));
    const result = await run(store, ['answer']);
    assert.equal(result.exitCode, 2);
    for (const word of ['continue', 'keep', 'stop']) {
      assert.ok(
        result.stderr.includes(`foedrum answer <issue> ${word}`),
        `${word} is not in:\n${result.stderr}`,
      );
    }
    store.close();
  });

  it('answers keep to the one question: the parts are recorded and the step is scheduled', async () => {
    const store = storeOf(stuckAtEvents('pint', sanitize));
    const before = store.lastEventId();
    const result = await run(store, ['answer', '100', 'keep']);
    assert.equal(result.exitCode, 0, result.stderr);
    const appended = store.eventsAfter(before).map(({ event }) => event.type);
    assert.deepStrictEqual(appended.slice(0, 3), ['order.kept', 'batch.resumed', 'step.scheduled']);
    store.close();
  });

  it('answers stop to end the batch', async () => {
    const store = storeOf(stuckAtEvents('pint', sanitize));
    const before = store.lastEventId();
    const result = await run(store, ['answer', '100', 'stop']);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepStrictEqual(
      store.eventsAfter(before).map(({ event }) => event.type),
      ['batch.cancelled'],
    );
    store.close();
  });
});
