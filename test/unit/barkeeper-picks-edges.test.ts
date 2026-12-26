// The edges of the Barkeeper's picks: what `foedrum pick` replies and takes no pick of, when the
// engineer's command compares none, and what counts as the same. Through runCli on an in-memory
// event store: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { stuckOptions } from '../../src/engine/decide.ts';
import type { Event } from '../../src/schemas/events.ts';
import { append, eventsOf, REASON } from '../helpers/barkeeper.ts';
import {
  ANSWERED,
  comparedIn,
  counted,
  engineer,
  pick,
  picked,
  recipeQuestion,
} from '../helpers/barkeeper-picks.ts';
import { fail } from '../helpers/barkeeper-stands.ts';
import {
  failedStop,
  findingsStop,
  fromBarkeeper,
  questionsStop,
  stopRecipes,
  storeAt,
} from '../helpers/barkeeper-stops.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { barkeeperComparedEvent, eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';

/** The question for a store, with all a stop of questions offers: another recipe among it. */
const openQuestion = (): Event[] =>
  questionsStop().map((event) =>
    event.type === 'batch.stuck' ? { ...event, options: stuckOptions(event.reason) } : event,
  );

describe('what foedrum pick says', () => {
  it('replies that the pick is recorded and that nothing ran, by barkeeper', async () => {
    const result = await pick(storeAt(failedStop()), ['retry', '100']);
    assert.equal(result.stdout, 'the pick is recorded, nothing ran\nby barkeeper\n');
  });

  it('takes no pick of a command that only reads', async () => {
    const store = storeAt(failedStop());
    const count = eventsOf(store).length;
    const result = await pick(store, ['status']);
    assert.equal(result.exitCode, 1, result.stdout);
    assert.match(result.stderr, /status answers no stop/);
    assert.equal(eventsOf(store).length, count);
  });
});

describe('when the engineer’s command compares a pick', () => {
  it('compares none once the Barkeeper’s own command ended the stop', async () => {
    const store = storeAt(failedStop());
    await picked(store, ['retry', '100']);
    await engineer(store, ['grant', 'retry']);
    const ran = await fromBarkeeper(store, ['retry', '100']);
    assert.equal(ran.exitCode, 0, ran.stderr);
    await engineer(store, ['cancel', '100']);
    assert.ok(eventsOf(store).some((event) => event.type === 'batch.cancelled'));
    assert.deepEqual(comparedIn(store), []);
  });

  it('compares it when the recipe of the question no longer loads', async () => {
    const store = storeAt(questionsStop());
    await picked(store, ['answer', '100', 'redis']);
    await engineer(store, ['cancel', '100'], { recipes: () => ({ find: () => undefined }) });
    assert.deepEqual(comparedIn(store), [
      barkeeperComparedEvent({
        kind: 'questions',
        picked: { command: 'answer', answer: ['redis'], reason: REASON },
        command: 'cancel',
        by: 'bea',
        at: ANSWERED,
      }),
    ]);
  });
});

describe('a command Foedrum gives by itself', () => {
  it('compares none, as serve’s cancel of a batch it ordered', async () => {
    const store = storeAt(failedStop());
    await picked(store, ['cancel', '100']);
    const log = createCommandLog({ store, recipes: stopRecipes });
    const command = { kind: 'cancel', batchId: 'b1', by: 'foedrum', via: 'terminal' } as const;
    const decision = log.issue(command, new Date(ANSWERED));
    assert.equal(decision.kind, 'accepted', decision.kind === 'refused' ? decision.reason : '');
    assert.ok(eventsOf(store).some((event) => event.type === 'batch.cancelled'));
    assert.deepEqual(comparedIn(store), []);
  });
});

describe('a pick typed again', () => {
  const picks = (events: readonly Event[]): number =>
    events.filter((event) => event.type === 'barkeeper.picked').length;

  it('records nothing when it is the one its stop holds', async () => {
    const store = storeAt(failedStop());
    await picked(store, ['retry', '100']);
    const count = eventsOf(store).length;
    await picked(store, ['retry', '100']);
    assert.equal(eventsOf(store).length, count);
  });

  it('is recorded with another reason', async () => {
    const store = storeAt(failedStop());
    await picked(store, ['retry', '100'], {}, 'the failure looks transient');
    await picked(store, ['retry', '100'], {}, 'the failure is in the runner');
    assert.equal(picks(eventsOf(store)), 2);
  });

  it('is recorded at a new stop', async () => {
    const store = storeAt(failedStop());
    await picked(store, ['retry', '100']);
    await engineer(store, ['retry', '100']);
    fail(store, 'plan');
    await picked(store, ['retry', '100']);
    assert.equal(picks(eventsOf(store)), 2);
  });
});

describe('what counts as the same as a pick, at its edges', () => {
  it('a recipe answer picked is the same once the asking recipe no longer loads', async () => {
    const store = storeAt(recipeQuestion());
    await picked(store, ['answer', '100', 'nip']);
    const nip = fakeRecipe({ steps: ['taste'] });
    const gone = { recipes: () => fakeRecipes({ nip }) };
    await engineer(store, ['recipe', '100', 'nip', 'it is small'], gone);
    assert.deepEqual(await counted(store), ['recipe: same as yours 1 of 1 times']);
  });

  it('a recipe command at a stop that asked for none records no recipe question', async () => {
    const store = storeAt(failedStop());
    await picked(store, ['recipe', '100', 'nip', 'it is small']);
    await engineer(store, ['recipe', '100', 'nip', 'one file changes']);
    assert.deepEqual(comparedIn(store), [
      barkeeperComparedEvent({
        kind: 'recipe',
        picked: { command: 'recipe', answer: ['nip'], reason: REASON },
        command: 'recipe',
        answer: ['nip'],
        by: 'bea',
        at: ANSWERED,
      }),
    ]);
  });

  it('two commands with no answer differ at a recipe question too', async () => {
    const store = storeAt(recipeQuestion());
    await picked(store, ['retry', '100']);
    await engineer(store, ['cancel', '100']);
    assert.deepEqual(await counted(store), ['retry: same as yours 0 of 1 times']);
  });

  it('a recipe picked differs from an answer of its name to a question of no recipe', async () => {
    const store = storeAt(openQuestion());
    await picked(store, ['recipe', '100', 'nip', 'it is small']);
    await engineer(store, ['answer', '100', 'nip']);
    assert.deepEqual(await counted(store), ['recipe: same as yours 0 of 1 times']);
  });

  it('findings are the same in whatever order their numbers are typed', async () => {
    const store = storeAt(findingsStop());
    await picked(store, ['answer', '100', 'fix', '2,1']);
    await engineer(store, ['answer', '100', 'fix', '1,2']);
    assert.deepEqual(await counted(store), ['findings: same as yours 1 of 1 times']);
  });
});

describe('foedrum replay after an issue is ordered again', () => {
  it('leaves out the comparisons of the earlier batch', async () => {
    const store = storeAt(failedStop());
    await picked(store, ['retry', '100']);
    await engineer(store, ['cancel', '100']);
    const replayed = async (): Promise<string> => {
      const context = storeCliContext(store, stopRecipes);
      const result = await runCli(['replay', '100'], context);
      assert.equal(result.exitCode, 0, result.stderr);
      return result.stdout;
    };
    assert.match(await replayed(), /barkeeper\.compared/);
    append(store, [eventBuilders['batch.ordered']({ batchId: 'b2', order: { issue: 100 } })]);
    const again = await replayed();
    assert.match(again, /^Batch b2,/);
    assert.doesNotMatch(again, /barkeeper\.compared/);
  });
});
