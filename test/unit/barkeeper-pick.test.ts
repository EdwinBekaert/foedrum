// `foedrum pick <command> --reason`: the command the Barkeeper would give at a batch's present
// stop, recorded and not run, and what it takes no pick of. Through runCli on an in-memory event
// store: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { BARKEEPER, eventsOf, grantsOf, REASON } from '../helpers/barkeeper.ts';
import { pick, picked, recipeQuestion } from '../helpers/barkeeper-picks.ts';
import { history, recipes } from '../helpers/barkeeper-stands.ts';
import {
  batchIn,
  failedStop,
  findingsStop,
  planStop,
  proposalsStop,
  questionsStop,
  recipeStop,
  stopRecipes,
  storeAt,
} from '../helpers/barkeeper-stops.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { barkeeperPickedEvent } from '../helpers/events.ts';

const WHY = 'the order is one small change';

/** What `run` adds to `store`. */
const addedBy = async (store: EventStore, run: () => Promise<void>): Promise<Event[]> => {
  const count = eventsOf(store).length;
  await run();
  return eventsOf(store).slice(count);
};

/** `foedrum pick <argv>` is refused, saying `why`, and records nothing. */
const refused = async (
  events: () => Event[],
  argv: readonly string[],
  why: RegExp,
): Promise<void> => {
  const store = storeAt(events());
  const count = eventsOf(store).length;
  const result = await pick(store, argv);
  assert.notEqual(result.exitCode, 0, `pick ${argv.join(' ')} was accepted: ${result.stdout}`);
  assert.match(result.stderr, why);
  assert.doesNotMatch(result.stderr, /unknown command "pick"/);
  assert.equal(eventsOf(store).length, count);
};

describe('foedrum pick', () => {
  it('records the command after pick, read as foedrum would read it, with its reason', async () => {
    const store = storeAt(recipeStop());
    const added = await addedBy(store, () => picked(store, ['answer', '100', 'nip'], {}, WHY));
    assert.deepEqual(added, [
      barkeeperPickedEvent({ kind: 'recipe', command: 'answer', answer: ['nip'], reason: WHY }),
    ]);
  });

  it('records findings marked all by their numbers', async () => {
    const store = storeAt(findingsStop());
    const added = await addedBy(store, () => picked(store, ['answer', '100', 'fix', 'all']));
    assert.deepEqual(added, [
      barkeeperPickedEvent({ kind: 'findings', command: 'answer', answer: ['fix 1,2'] }),
    ]);
  });

  it('is refused as foedrum refuses the command when the answers do not fit the stop', async () => {
    await refused(questionsStop, ['answer', '100', 'redis', 'sqlite'], /1 question/);
  });

  it('is refused without --reason or with a blank one, and records nothing', async () => {
    for (const reason of [[], ['--reason', '  ']]) {
      const store = storeAt(failedStop());
      const count = eventsOf(store).length;
      const context = storeCliContext(store, stopRecipes, { surface: BARKEEPER });
      const result = await runCli(['pick', 'retry', '100', ...reason], context);
      assert.notEqual(result.exitCode, 0, result.stdout);
      assert.match(result.stderr, /--reason/);
      assert.equal(eventsOf(store).length, count);
    }
  });

  it('a pick decides nothing', async () => {
    const store = storeAt(failedStop());
    const { lane } = batchIn(store);
    const added = await addedBy(store, () => picked(store, ['retry', '100']));
    assert.deepEqual(added, [barkeeperPickedEvent()]);
    assert.equal(lane.kind, 'stuck');
    assert.deepStrictEqual(batchIn(store).lane, lane);
  });

  it('of a recipe applies no effects of one', async () => {
    const store = storeAt(failedStop());
    const applied: string[] = [];
    const added = await addedBy(store, () =>
      picked(store, ['recipe', '100', 'nip', 'smaller'], {
        applyEffects: async (batchId) => {
          applied.push(batchId);
          return [];
        },
      }),
    );
    assert.deepEqual(added, [
      barkeeperPickedEvent({ kind: 'recipe', command: 'recipe', answer: ['nip'] }),
    ]);
    assert.deepEqual(applied, []);
  });

  it('is taken only from the surface barkeeper, not from the terminal or the plugin', async () => {
    for (const via of [[], ['--via', 'plugin']]) {
      const store = storeAt(failedStop());
      const count = eventsOf(store).length;
      const argv = ['pick', 'retry', '100', '--reason', REASON, ...via];
      const result = await runCli(argv, storeCliContext(store, stopRecipes));
      assert.notEqual(result.exitCode, 0, result.stdout);
      assert.match(result.stderr, /Barkeeper/);
      assert.equal(eventsOf(store).length, count);
    }
  });

  it('is not taken through foedrum once', async () => {
    const store = storeAt(failedStop());
    const count = eventsOf(store).length;
    const argv = ['once', 'pick', 'retry', '100', '--reason', REASON];
    const context = storeCliContext(store, stopRecipes, { surface: BARKEEPER });
    const result = await runCli(argv, context);
    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.match(result.stderr, /a pick is the Barkeeper's own/);
    assert.doesNotMatch(result.stderr, /unknown command "pick"/);
    assert.equal(eventsOf(store).length, count);
  });

  it('is taken only for a kind that was not handed over', async () => {
    const granted = storeAt(failedStop(), grantsOf(['retry']));
    const count = eventsOf(granted).length;
    const result = await pick(granted, ['retry', '100']);
    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.match(result.stderr, /the Barkeeper has the right retry/);
    assert.equal(eventsOf(granted).length, count);
    // The right of another kind leaves the pick open.
    await picked(storeAt(failedStop(), grantsOf(['cancel'])), ['retry', '100']);
  });

  it('is taken only for a batch that is Stuck', async () => {
    // The batch brews and never stopped; a cancel is a command it takes.
    const store = storeAt(history());
    const count = eventsOf(store).length;
    const result = await pick(store, ['cancel', '100'], { recipes: () => recipes });
    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.match(result.stderr, /is brewing, not Stuck: nothing to pick for/);
    assert.equal(eventsOf(store).length, count);
  });

  it('of a command its stop does not offer is refused', async () => {
    await refused(
      failedStop,
      ['approve', '100'],
      /is stuck on attempts exhausted, not on a plan to review/,
    );
  });

  it('says nothing of a recorded pick when the command itself refuses it', async () => {
    const result = await pick(storeAt(failedStop()), ['approve', '100']);
    assert.match(result.stderr, /not on a plan to review/);
    assert.equal(result.stdout, '');
  });

  it('of a pause, which answers no stop, is refused', async () => {
    await refused(failedStop, ['pause', '100'], /this pause answers no Stuck batch's stop/);
  });

  it('of a command that is never handed over, lauter, is refused', async () => {
    await refused(planStop, ['lauter', '100'], /cannot run lauter: no right hands it over/);
  });

  it('of an answer to a list of proposals, which stays the engineer’s, is refused', async () => {
    await refused(proposalsStop, ['answer', '100', '1'], /engineer/);
  });

  it('of the kind settings is refused, and foedrum.jsonc stays as it was', async () => {
    const writes: string[] = [];
    const store = storeAt(failedStop());
    const count = eventsOf(store).length;
    const result = await pick(store, ['concurrency', '9'], {
      configFile: { read: () => '{}', write: (text) => writes.push(text) },
    });
    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.match(result.stderr, /a change of settings answers no stop/);
    assert.doesNotMatch(result.stderr, /unknown command "pick"/);
    assert.deepEqual(writes, []);
    assert.equal(eventsOf(store).length, count);
  });

  it('of the kind nipper is refused before anything is ordered', async () => {
    await refused(
      failedStop,
      ['recipe', '101', 'nip', 'a small fix'],
      /this recipe answers no Stuck batch's stop/,
    );
  });

  it('whose words hold what looks like a secret is refused and not recorded', async () => {
    // Built at run time: written out, it would be refused by the commit secret scan.
    const shaped = ['ghp', 'a1B2'.repeat(9)].join('_');
    // Without the word the same pick is recorded.
    await picked(storeAt(recipeQuestion()), ['answer', '100', 'nip']);
    for (const [argv, reason] of [
      [['answer', '100', shaped], REASON],
      [['answer', '100', 'nip'], `use ${shaped}`],
    ] as const) {
      const store = storeAt(recipeQuestion());
      const count = eventsOf(store).length;
      const result = await pick(store, argv, {}, reason);
      assert.notEqual(result.exitCode, 0, result.stdout);
      assert.match(result.stderr, /secret/i);
      assert.ok(!`${result.stdout}${result.stderr}`.includes(shaped), 'the word is repeated');
      assert.equal(eventsOf(store).length, count);
    }
  });
});
