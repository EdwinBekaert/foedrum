// `foedrum answer --note` on every answer (ADR 0469, ADR 0908a, amended): a question's answers and a
// proposal choice take the note as a findings answer does, a refused answer names the line to type,
// and nothing is recorded for it. Through runCli with an in-memory event store and through decide;
// no process starts.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { answerNoteOf, MAX_ROUTE_INPUT_BYTES } from '../../src/brewers/attempt-plan.ts';
import { runCli } from '../../src/cli/run.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { LearningProposal } from '../../src/schemas/learning-list.ts';
import type { Question } from '../../src/schemas/step-outcome.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';

const note = 'Say in the ADR that a note rides with every answer';
const at = '2026-10-15T12:00:00.000Z';
const source = { batch: '908-1', step: 'taste', attempt: 1 };
const proposed: LearningProposal[] = [
  {
    id: 'poll-needs-a-deadline',
    kind: 'rule',
    text: 'A poll names its deadline',
    scope: 'src/engine',
    recipe: 'nip',
    sources: [source],
  },
  {
    id: 'say-when-the-order-is-wide',
    kind: 'guidance',
    text: 'Choose deep-brew for an order that changes a public interface',
    scope: 'recipes',
    recipe: 'deep-brew',
    sources: [source],
  },
  {
    id: 'name-the-stub',
    kind: 'rule',
    text: 'A stub throws not implemented',
    scope: 'test',
    recipe: 'nip',
    sources: [source],
  },
];
const asked: Question[] = [
  {
    q: 'Which database should the cache use?',
    options: ['sqlite', 'redis'],
    recommended: 'sqlite',
    whyBlocking: 'the schema depends on it',
  },
  {
    q: 'Keep the old endpoint?',
    options: ['yes', 'no'],
    recommended: 'yes',
    whyBlocking: 'clients may still call it',
  },
];
const recipes = fakeRecipes({
  learn: fakeRecipe({ steps: ['crop', 'act'], proposes: ['crop'], pullRequests: [] }),
  pint: fakeRecipe({ steps: ['plan', 'implement'] }),
});

/** Batch `batchId` of issue 100 at its first step, `stepId` of `recipe`, Stuck on `questions`. */
const stuckAt = (
  recipe: string,
  stepId: string,
  questions: readonly Question[],
  batchId = '100-1',
): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order: { issue: 100 }, routeBy: at }),
  recipeChosenBy.label({ batchId, recipe, reason: 'label' }),
  eventBuilders['step.scheduled']({ batchId, stepId, attempt: 1, deadlineAt: at }),
  eventBuilders['step.started']({ batchId, stepId, attempt: 1, at }),
  eventBuilders['batch.stuck']({
    batchId,
    reason: { kind: 'needs_input', stepId, questions: [...questions] },
    options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
    remindAt: '2026-10-17T12:00:00.000Z',
    at,
  }),
];
const questioned = (): Event[] => stuckAt('pint', 'plan', asked);
const learning = (): Event[] => stuckAt('learn', 'crop', [learningQuestion(proposed)]);

/** What an event holds beyond its type's fields as the schema has them. */
const resumedOf = (events: readonly Event[]) => {
  const resumed = events.find((event) => event.type === 'batch.resumed');
  assert.ok(resumed?.type === 'batch.resumed', JSON.stringify(events));
  return resumed;
};
const scheduledOf = (events: readonly Event[]): string[] =>
  events.flatMap((event) =>
    event.type === 'step.scheduled' ? [`${event.stepId}#${event.attempt}`] : [],
  );

/** The two lines a stop of proposals offers: some of them by number, or none. */
const proposalLines = (called: string): string[] => [
  `foedrum answer ${called} 1,3 [--note "<text>"]`,
  `foedrum answer ${called} none [--note "<text>"]`,
];

describe('foedrum answer --note: a question stop', () => {
  let store: EventStore;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    store.withTransaction((tx) => {
      for (const event of questioned()) tx.append(event);
    });
  });
  afterEach(() => store.close());
  const run = (argv: string[]) => runCli(argv, storeCliContext(store, recipes));
  const appendedSince = (since: number): Event[] =>
    store.eventsAfter(since).map(({ event }) => event);

  it('takes the note with the answers, records it on the answer, and resumes the step', async () => {
    const before = store.lastEventId();
    const result = await run(['answer', '100', 'sqlite', 'no, drop it', '--note', note]);
    assert.equal(result.exitCode, 0, result.stderr);
    const events = appendedSince(before);
    assert.equal(resumedOf(events).note, note);
    assert.deepEqual(scheduledOf(events), ['plan#2']);
    const received = events.find((event) => event.type === 'input.received');
    assert.ok(received?.type === 'input.received');
    assert.deepEqual(received.answers, [
      { q: asked[0]?.q, answer: 'sqlite' },
      { q: asked[1]?.q, answer: 'no, drop it' },
    ]);
  });

  it('records the answers of a question with no note as before: regression test', async () => {
    const before = store.lastEventId();
    const result = await run(['answer', '100', 'sqlite', 'no, drop it']);
    assert.equal(result.exitCode, 0, result.stderr);
    const events = appendedSince(before);
    assert.equal(resumedOf(events).note, undefined);
    assert.deepEqual(scheduledOf(events), ['plan#2']);
  });

  it('refuses too few answers with a note too, with the line to type, appending nothing', async () => {
    const before = store.lastEventId();
    assert.deepStrictEqual(await run(['answer', '100', 'sqlite', '--note', note]), {
      exitCode: 1,
      stdout: '',
      stderr:
        'foedrum answer: #100 asked 2 questions; give one answer to each, in order: foedrum answer 100 "<answer 1>" "<answer 2>" [--note "<text>"]\n',
    });
    assert.equal(store.lastEventId(), before);
  });

  it('refuses no answer at all with the line of this stop, appending nothing', async () => {
    const before = store.lastEventId();
    for (const words of [[], ['--note', note]]) {
      const result = await run(['answer', '100', ...words]);
      assert.equal(result.exitCode, 2, words.join(' '));
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /^foedrum answer: missing <answers>/);
      assert.ok(
        result.stderr.includes('foedrum answer 100 "<answer 1>" "<answer 2>" [--note "<text>"]'),
        result.stderr,
      );
      assert.ok(!result.stderr.includes('1,3'), 'the form of a stop of proposals');
    }
    assert.equal(store.lastEventId(), before);
  });
});

describe('foedrum answer --note: a stop of proposals (ADR 0908a)', () => {
  let store: EventStore;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    store.withTransaction((tx) => {
      for (const event of learning()) tx.append(event);
    });
  });
  afterEach(() => store.close());
  const run = (argv: string[]) => runCli(argv, storeCliContext(store, recipes));

  it('takes the note with the numbers, records both on the answer, and goes on to the step after', async () => {
    const before = store.lastEventId();
    const result = await run(['answer', '100', '1,3', '--note', note]);
    assert.equal(result.exitCode, 0, result.stderr);
    const events = store.eventsAfter(before).map(({ event }) => event);
    const resumed = resumedOf(events);
    assert.deepEqual(resumed.accepted, [1, 3]);
    assert.equal(resumed.note, note);
    assert.deepEqual(scheduledOf(events), ['act#1']);
  });

  it('takes the note with none too, which accepts no proposal', async () => {
    const before = store.lastEventId();
    const result = await run(['answer', '100', 'none', '--note', note]);
    assert.equal(result.exitCode, 0, result.stderr);
    const resumed = resumedOf(store.eventsAfter(before).map(({ event }) => event));
    assert.deepEqual(resumed.accepted, []);
    assert.equal(resumed.note, note);
  });

  it('records a choice with no note as before: regression test', async () => {
    const before = store.lastEventId();
    const result = await run(['answer', '100', '1']);
    assert.equal(result.exitCode, 0, result.stderr);
    const resumed = resumedOf(store.eventsAfter(before).map(({ event }) => event));
    assert.deepEqual(resumed.accepted, [1]);
    assert.equal(resumed.note, undefined);
  });

  it('refuses a number past the last proposal with a note too, naming the lines to type, appending nothing', async () => {
    const before = store.lastEventId();
    const result = await run(['answer', '100', '7', '--note', note]);
    assert.equal(result.exitCode, 1, result.stderr);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /"7" is not an answer/);
    for (const line of proposalLines('100')) assert.ok(result.stderr.includes(line), result.stderr);
    assert.equal(store.lastEventId(), before);
  });

  it('refuses a second answer, naming the lines to type, appending nothing', async () => {
    const before = store.lastEventId();
    const result = await run(['answer', '100', '1', '2']);
    assert.equal(result.exitCode, 1, result.stderr);
    assert.equal(result.stdout, '');
    for (const line of proposalLines('100')) assert.ok(result.stderr.includes(line), result.stderr);
    assert.equal(store.lastEventId(), before);
  });

  it('refuses no answer at all with the lines of this stop, appending nothing', async () => {
    const before = store.lastEventId();
    const result = await run(['answer', '100']);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^foedrum answer: missing <answers>/);
    for (const line of proposalLines('100')) assert.ok(result.stderr.includes(line), result.stderr);
    assert.ok(!result.stderr.includes('<answer 1>'), 'the form of a question');
    assert.equal(store.lastEventId(), before);
  });
});

describe('answerNoteOf: what the step after a proposal choice is given (ADR 0908a)', () => {
  const context: Context = {
    now: new Date(at),
    reminderMs: 48 * hour,
    routingMs: hour,
    recipes,
  };
  const question = learningQuestion(proposed).q;
  /** The batch after a person answered `text` to the list, with `given` as the note when it has one. */
  const answered = (text: string, given?: string) => {
    const command: Command = {
      kind: 'answer',
      batchId: '100-1',
      by: 'octocat',
      via: 'terminal',
      answers: [{ q: question, answer: text }],
      ...(given === undefined ? {} : { note: given }),
    };
    const decision = decide(fold(learning()), command, context);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    const events = decision.kind === 'accepted' ? decision.events : [];
    const batch = fold([...learning(), ...events]).batches.get('100-1');
    assert.ok(batch !== undefined);
    return batch;
  };
  const refOf = (stepId: string) => ({ batchId: '100-1', stepId, attempt: 1 });

  it('gives the attempt of the step after the note as one input of its own', () => {
    const input = answerNoteOf(answered('1,3', note), refOf('act'));
    assert.ok(input !== undefined, 'the step after gets no note input');
    assert.ok(input.text.includes(note), input.text);
  });

  it('gives the step after nothing when the answer had no note', () => {
    assert.equal(answerNoteOf(answered('1,3'), refOf('act')), undefined);
  });

  it('gives the step that asked nothing: its question was answered, not its work', () => {
    assert.equal(answerNoteOf(answered('1,3', note), refOf('crop')), undefined);
  });

  it('leaves out a line of the note that looks like a secret, and keeps the others', () => {
    // Built at run time: the scan reads this file's lines as any other's.
    const looksLikeKey = ['ghp', 'a1B2c3D4e5'.repeat(4)].join('_');
    const text = ['Accept the first', `Use ${looksLikeKey} to push`, 'Then run the tests'].join(
      '\n',
    );
    const input = answerNoteOf(answered('none', text), refOf('act'));
    assert.ok(input !== undefined);
    assert.ok(!input.text.includes(looksLikeKey), 'the secret reached the prompt');
    assert.ok(input.text.includes('Accept the first'), input.text);
    assert.ok(input.text.includes('Then run the tests'), input.text);
  });

  it('cuts a long note to the most a route input holds, never half a character', () => {
    const long = `${'€'.repeat(100_000)} the end`;
    const input = answerNoteOf(answered('none', long), refOf('act'));
    assert.ok(input !== undefined);
    assert.ok(Buffer.byteLength(input.text) <= MAX_ROUTE_INPUT_BYTES, `${input.text.length} chars`);
    assert.ok(input.text.includes('€'.repeat(100)), 'the start of the note stays');
    assert.ok(!input.text.includes(String.fromCharCode(0xfffd)), 'no character is cut in half');
    assert.ok(!input.text.includes('the end'), 'the end of the note is cut');
  });
});
