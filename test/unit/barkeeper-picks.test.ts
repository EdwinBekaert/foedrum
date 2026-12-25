// A pick beside the engineer's command that ends its stop, what counts as the same, and what
// `foedrum picks` and `foedrum replay` show of it. Through runCli on an in-memory event store: no
// process starts.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runCli } from '../../src/cli/run.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { batchOf, logPathOf, mergeLogs, planFlush } from '../../src/engine/state-branch.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import { Event } from '../../src/schemas/events.ts';
import { append, eventsOf, REASON, schemaTakes } from '../helpers/barkeeper.ts';
import {
  ANSWERED,
  comparedIn,
  counted,
  engineer,
  picked,
  recipeQuestion,
} from '../helpers/barkeeper-picks.ts';
import {
  BREW_TIP,
  fail,
  history,
  issue,
  lineInClone,
  PLAN_TIP,
  recipes,
  resolveRewindCommits,
  review,
  START,
} from '../helpers/barkeeper-stands.ts';
import {
  batchIn,
  failedStop,
  findingsStop,
  fromBarkeeper,
  planStop,
  pushStop,
  questionsStop,
  stopRecipes,
  storeAt,
} from '../helpers/barkeeper-stops.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { barkeeperComparedEvent, barkeeperPickedEvent, eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { config } from '../helpers/serve-brewery.ts';

/** The overrides of a command on a batch of `history`, whose commits git reads from a fake. */
const alongLine = {
  recipes: () => recipes,
  resolveRewindCommits,
  firstParentLine: lineInClone,
};

/** A batch of `history` Stuck at brew, with no right handed over. */
const worked = (): EventStore => {
  const store = storeAt(history());
  fail(store, 'brew');
  return store;
};

/** A batch of `history` whose plan, which its recipe lets a person lauter, waits for a review. */
const planned = (): EventStore => {
  const store = storeAt(history());
  review(store, 'plan');
  return store;
};

/** A batch of `history` whose order is in the target repository `web`. */
const webOrder = { issue: 100, repo: 'acme/web' };

/** The overrides of a command on `web#100`, whose alias the configuration names. */
const inWeb = () => {
  const web = { alias: 'web', intake: { labels: ['foedrum'] } };
  const brewery = BreweryConfig.parse(JSON.parse(config({}, web)));
  return { ...alongLine, config: () => brewery };
};

/** The engineer's command `argv`; lauter is what only brew's driver gives, so it is issued here. */
const given = async (store: EventStore, argv: readonly string[]): Promise<void> => {
  if (argv[0] !== 'lauter') return engineer(store, argv);
  const command = { kind: 'lauter', batchId: 'b1', by: 'bea', via: 'terminal' } as const;
  const log = createCommandLog({ store, recipes });
  const decision = log.issue(command, new Date(ANSWERED));
  assert.equal(decision.kind, 'accepted', decision.kind === 'refused' ? decision.reason : '');
};

describe('a pick and the engineer’s command', () => {
  it('a pick recorded before the engineer’s answer counts, and one after it does not', async () => {
    const store = storeAt(failedStop());
    await picked(store, ['retry', '100']);
    await engineer(store, ['retry', '100']);
    // The batch had a stop and brews now, where a cancel is still a command it takes.
    const count = eventsOf(store).length;
    const result = await fromBarkeeper(store, ['pick', 'cancel', '100']);
    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.equal(eventsOf(store).length, count);
    assert.deepEqual(await counted(store), ['retry: same as yours 1 of 1 times']);
  });

  it('are held after the answer in one event, with the reason, who gave the command and when', async () => {
    const store = storeAt(failedStop());
    await picked(store, ['retry', '100']);
    await engineer(store, ['skip', '100']);
    assert.deepEqual(comparedIn(store), [
      barkeeperComparedEvent({ command: 'skip', by: 'bea', at: ANSWERED }),
    ]);
  });

  it('gives the batch the same events as the command without a pick', async () => {
    const at = (events: () => Event[]) => () => storeAt(events());
    type Case = readonly [() => EventStore, string[], string[], typeof alongLine?];
    const cases: readonly Case[] = [
      [at(failedStop), ['retry', '100'], ['retry', '100']],
      [at(failedStop), ['skip', '100'], ['cancel', '100']],
      [at(failedStop), ['retry', '100'], ['recipe', '100', 'nip', 'smaller']],
      [at(questionsStop), ['answer', '100', 'redis'], ['answer', '100', 'sqlite']],
      [at(findingsStop), ['answer', '100', 'fix', 'all'], ['answer', '100', 'ignore', 'all']],
      [at(planStop), ['approve', '100'], ['approve', '100']],
      [planned, ['retry', '100'], ['lauter'], alongLine],
      [at(pushStop), ['answer', '100', 'stop'], ['answer', '100', 'allow', 'a build output']],
    ];
    for (const [setup, pickArgv, argv, overrides] of cases) {
      const name = `pick ${pickArgv.join(' ')}, then ${argv.join(' ')}`;
      const plain = setup();
      const plainBefore = eventsOf(plain).length;
      await given(plain, argv);
      const store = setup();
      await picked(store, pickArgv, overrides);
      const before = eventsOf(store).length;
      await given(store, argv);
      const added = eventsOf(store).slice(before);
      const [compared, ...more] = comparedIn(store);
      assert.ok(compared, `${name}: nothing was compared`);
      assert.deepEqual(more, [], name);
      assert.equal(batchOf(compared), undefined, name);
      assert.deepEqual(
        added.filter((event) => (event.type as string) !== 'barkeeper.compared'),
        eventsOf(plain).slice(plainBefore),
        name,
      );
    }
  });

  it('are not compared by a command that ends no stop, and the pick waits for the one that does', async () => {
    const store = storeAt(failedStop());
    await picked(store, ['retry', '100']);
    await engineer(store, ['pause', '100']);
    assert.deepEqual(comparedIn(store), []);
    await engineer(store, ['retry', '100']);
    assert.equal(comparedIn(store).length, 1);
  });

  it('are compared by a command that ends the stop and leads straight to a new one', async () => {
    // A claimed pull request's batch, whose only step a skip leaves at the stop for its brief.
    const claimed = { head: 'a'.repeat(40), base: 'main', author: 'ann' };
    const events = failedStop('nip', 'taste').map((event) =>
      event.type === 'batch.ordered' ? { ...event, claimedPullRequest: claimed } : event,
    );
    const nip = fakeRecipe({ steps: ['taste'], pullRequests: [] });
    const guest = { recipes: () => fakeRecipes({ nip }) };
    const store = storeAt(events);
    await picked(store, ['skip', '100'], guest);
    await engineer(store, ['skip', '100'], guest);
    const { lane } = batchIn(store);
    assert.equal(lane.kind === 'stuck' ? lane.reason.kind : lane.kind, 'guest_brief');
    assert.deepEqual(comparedIn(store), [
      barkeeperComparedEvent({
        kind: 'skip',
        picked: { command: 'skip', answer: [], reason: REASON },
        command: 'skip',
        by: 'bea',
        at: ANSWERED,
      }),
    ]);
  });

  it('are not compared when the engine ends the stop, as its pull request merges', async () => {
    const claimed = { head: 'a'.repeat(40), base: 'main', author: 'ann' };
    const ordered = { order: webOrder, claimedPullRequest: claimed };
    const store = storeAt(history({ ordered }));
    fail(store, 'brew');
    await picked(store, ['retry', 'web#100'], inWeb());
    const pullRequest = 'https://github.com/acme/web/pull/100';
    const ended = eventBuilders['pull_request.ended']({ pullRequest });
    issue(store, { kind: 'record', event: ended });
    assert.ok(
      eventsOf(store).some((event) => event.type === 'batch.cancelled' && event.by === 'foedrum'),
    );
    assert.deepEqual(comparedIn(store), []);
  });

  it('a reminder of the same stop keeps the pick', async () => {
    const store = storeAt(failedStop());
    await picked(store, ['retry', '100']);
    // Past the time the stop's reminder is due.
    const due = new Date('2026-10-18T09:00:00.000Z');
    const log = createCommandLog({ store, recipes: stopRecipes });
    const reminded = log.issue({ kind: 'remind', batchId: 'b1' }, due);
    assert.equal(reminded.kind, 'accepted', reminded.kind === 'refused' ? reminded.reason : '');
    await engineer(store, ['retry', '100'], { now: () => due });
    assert.equal(comparedIn(store).length, 1);
  });

  it('keeps the picks of two stopped batches apart', async () => {
    const second = failedStop().map((event) => {
      const moved = { ...event, batchId: 'b2' } as Event;
      return moved.type === 'batch.ordered' ? { ...moved, order: { issue: 101 } } : moved;
    });
    const store = storeAt([...failedStop(), ...second]);
    await picked(store, ['retry', '100'], {}, 'of the first batch');
    await picked(store, ['skip', '101'], {}, 'of the second batch');
    await engineer(store, ['skip', '101']);
    await engineer(store, ['retry', '100']);
    const same = (issue: number, command: string, reason: string) =>
      barkeeperComparedEvent({
        kind: command,
        order: { issue },
        picked: { command, answer: [], reason },
        command,
        by: 'bea',
        at: ANSWERED,
      });
    assert.deepEqual(comparedIn(store), [
      same(101, 'skip', 'of the second batch'),
      same(100, 'retry', 'of the first batch'),
    ]);
  });

  it('a new stop of the batch starts without one', async () => {
    const store = storeAt(failedStop());
    await picked(store, ['retry', '100']);
    await engineer(store, ['retry', '100']);
    fail(store, 'plan');
    await engineer(store, ['retry', '100']);
    assert.equal(comparedIn(store).length, 1);
  });

  it('of two picks for one stop the last before the answer counts, once', async () => {
    const store = storeAt(failedStop());
    await picked(store, ['retry', '100']);
    await picked(store, ['skip', '100']);
    await engineer(store, ['skip', '100']);
    assert.equal(comparedIn(store).length, 1);
    assert.deepEqual(await counted(store), ['skip: same as yours 1 of 1 times']);
  });

  it('a command through once counts as the engineer’s answer', async () => {
    const store = storeAt(failedStop());
    await picked(store, ['retry', '100']);
    const result = await fromBarkeeper(store, ['once', 'retry', '100']);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(comparedIn(store), [barkeeperComparedEvent({ via: 'once' })]);
    assert.deepEqual(await counted(store), ['retry: same as yours 1 of 1 times']);
  });

  it('a decision the Barkeeper made on a right does not count, and its pick reaches no later stop', async () => {
    const store = storeAt(failedStop());
    await picked(store, ['retry', '100']);
    await engineer(store, ['grant', 'retry']);
    const result = await fromBarkeeper(store, ['retry', '100']);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(comparedIn(store), []);
    fail(store, 'plan');
    await engineer(store, ['retry', '100']);
    assert.deepEqual(comparedIn(store), []);
  });
});

describe('what counts as the same as a pick', () => {
  /** What `foedrum picks` counts once the engineer gave `argv` on a stop picked with `pickArgv`. */
  const after = async (
    events: () => Event[],
    pickArgv: readonly string[],
    argv: readonly string[],
  ): Promise<string[]> => {
    const store = storeAt(events());
    await picked(store, pickArgv);
    await engineer(store, argv);
    return counted(store);
  };

  it('an answer of another kind, such as a cancel at a recipe question, counts as different under the pick’s kind', async () => {
    assert.deepEqual(await after(recipeQuestion, ['answer', '100', 'nip'], ['cancel', '100']), [
      'recipe: same as yours 0 of 1 times',
    ]);
  });

  it('at a recipe question an answer picked is the same as the recipe command of that recipe', async () => {
    const argv = ['recipe', '100', 'nip', 'it is small'];
    assert.deepEqual(await after(recipeQuestion, ['answer', '100', 'nip'], argv), [
      'recipe: same as yours 1 of 1 times',
    ]);
  });

  it('at a recipe question a recipe command picked is the same as the answer of that recipe', async () => {
    const pickArgv = ['recipe', '100', 'nip', 'it is small'];
    assert.deepEqual(await after(recipeQuestion, pickArgv, ['answer', '100', 'nip']), [
      'recipe: same as yours 1 of 1 times',
    ]);
  });

  it('at a recipe question another recipe is different', async () => {
    const argv = ['recipe', '100', 'stout', 'it is large'];
    assert.deepEqual(await after(recipeQuestion, ['answer', '100', 'nip'], argv), [
      'recipe: same as yours 0 of 1 times',
    ]);
  });

  it('the same answer with other notes is the same', async () => {
    const pickArgv = ['answer', '100', 'redis', '--note', 'it is shared'];
    const argv = ['answer', '100', 'redis', '--note', 'we run it already'];
    assert.deepEqual(await after(questionsStop, pickArgv, argv), [
      'questions: same as yours 1 of 1 times',
    ]);
  });

  it('the same recipe with other reasons is the same', async () => {
    const pickArgv = ['recipe', '100', 'nip', 'it is small'];
    const argv = ['recipe', '100', 'nip', 'one file changes'];
    assert.deepEqual(await after(failedStop, pickArgv, argv), [
      'recipe: same as yours 1 of 1 times',
    ]);
  });

  it('another answer to the question is different', async () => {
    const argv = ['answer', '100', 'sqlite'];
    assert.deepEqual(await after(questionsStop, ['answer', '100', 'redis'], argv), [
      'questions: same as yours 0 of 1 times',
    ]);
  });

  it('findings marked the other way round are different', async () => {
    const pickArgv = ['answer', '100', 'fix', '1', 'ignore', '2'];
    const argv = ['answer', '100', 'fix', '2', 'ignore', '1'];
    assert.deepEqual(await after(findingsStop, pickArgv, argv), [
      'findings: same as yours 0 of 1 times',
    ]);
  });

  it('findings picked by their numbers are the same as the engineer’s all', async () => {
    const pickArgv = ['answer', '100', 'fix', '1,2'];
    assert.deepEqual(await after(findingsStop, pickArgv, ['answer', '100', 'fix', 'all']), [
      'findings: same as yours 1 of 1 times',
    ]);
  });

  it('an approval of a plan picked is the same as the engineer’s approval', async () => {
    assert.deepEqual(await after(planStop, ['approve', '100'], ['approve', '100']), [
      'plan: same as yours 1 of 1 times',
    ]);
  });

  /** A rewind to plan picked, then the engineer's `argv`. */
  const afterRewind = async (argv: readonly string[]): Promise<string[]> => {
    const store = worked();
    await picked(store, ['rewind', '100', 'plan', `acme/api=${PLAN_TIP}`], alongLine);
    await engineer(store, argv, alongLine);
    return counted(store);
  };

  it('a rewind to the same step is the same, whatever commit and note it takes', async () => {
    const argv = ['rewind', '100', 'plan', `acme/api=${START}`, '--note', 'start over'];
    assert.deepEqual(await afterRewind(argv), ['rewind: same as yours 1 of 1 times']);
  });

  it('a rewind to another step is different', async () => {
    const argv = ['rewind', '100', 'brew', `acme/api=${BREW_TIP}`];
    assert.deepEqual(await afterRewind(argv), ['rewind: same as yours 0 of 1 times']);
  });
});

/** A comparison of `kind`, where the engineer gave what was picked or not. */
const comparison = (kind: 'retry' | 'recipe' | 'cancel', same: boolean): Event => {
  const command = kind === 'recipe' ? 'recipe' : kind;
  const answer = kind === 'recipe' ? ['nip'] : [];
  const other = kind === 'recipe' ? { answer: ['stout'] } : { command: 'skip' };
  return barkeeperComparedEvent({
    kind,
    picked: { command, answer, reason: REASON },
    command,
    answer,
    ...(same ? {} : other),
  });
};

/** A store that holds `events`, checked by the schema. */
const holding = (events: readonly Event[]): EventStore => storeAt(events);

/** `foedrum picks` on `store`, which exits 0. */
const listed = async (store: EventStore): Promise<string> => {
  const result = await runCli(['picks'], storeCliContext(store, stopRecipes));
  assert.equal(result.exitCode, 0, result.stderr);
  return result.stdout;
};

describe('foedrum picks', () => {
  it('says per kind how many times the pick was the same as yours', async () => {
    const recipe = Array.from({ length: 20 }, (_, at) => comparison('recipe', at % 9 !== 4));
    const store = holding([comparison('cancel', true), ...recipe]);
    const lines = (await listed(store)).split('\n');
    assert.ok(lines.includes('recipe: same as yours 18 of 20 times'), lines.join('\n'));
    assert.deepEqual(await counted(store), [
      'cancel: same as yours 1 of 1 times',
      'recipe: same as yours 18 of 20 times',
    ]);
  });

  it('says time, not times, for a single answer', async () => {
    const lines = (await listed(holding([comparison('retry', true)]))).split('\n');
    assert.ok(lines.includes('retry: same as yours 1 of 1 time'), lines.join('\n'));
  });

  it('counts the last 20 answers of each kind', async () => {
    const later = Array.from({ length: 20 }, () => comparison('retry', true));
    const store = holding([
      comparison('cancel', false),
      comparison('retry', false),
      ...later,
      comparison('cancel', true),
    ]);
    assert.deepEqual(await counted(store), [
      'cancel: same as yours 1 of 2 times',
      'retry: same as yours 20 of 20 times',
    ]);
  });

  it('gives an answer without a pick no place among the 20', async () => {
    const store = storeAt(failedStop());
    await picked(store, ['retry', '100']);
    await engineer(store, ['retry', '100']);
    for (let at = 0; at < 20; at += 1) {
      fail(store, 'plan');
      await engineer(store, ['retry', '100']);
    }
    assert.deepEqual(await counted(store), ['retry: same as yours 1 of 1 times']);
  });

  it('prints one line while no pick has had its answer', async () => {
    const store = storeAt([...failedStop(), barkeeperPickedEvent()]);
    assert.match(await listed(store), /^[^\n]+\n$/);
    assert.deepEqual(await counted(store), []);
  });

  it('prints one line on a Brewery with no store yet', async () => {
    const empty = openSqliteEventStore(':memory:');
    const context = storeCliContext(empty, stopRecipes, { openStore: () => undefined });
    const result = await runCli(['picks'], context);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout, /^[^\n]+\n$/);
  });

  it('counts the same after rack’s archive has forgotten the batch, whose comparison stays', async () => {
    const store = storeAt(failedStop());
    await picked(store, ['skip', '100']);
    await engineer(store, ['skip', '100']);
    const before = await counted(store);
    assert.deepEqual(before, ['skip: same as yours 1 of 1 times']);
    const kept = comparedIn(store);
    store.forget(['b1']);
    assert.deepEqual(comparedIn(store), kept);
    assert.deepEqual(await counted(store), before);
    const published = mergeLogs(planFlush(new Map(), store.eventsAfter(0), 0));
    assert.deepEqual(
      published
        .map(({ event }) => Event.parse(event))
        .filter((event) => (event.type as string) === 'barkeeper.compared')
        .map((event) => [logPathOf(event), event]),
      kept.map((event) => ['events.jsonl', event]),
    );
  });

  it('counts a comparison published to the state branch after a restore', async () => {
    schemaTakes([barkeeperComparedEvent()]);
    const published = [{ id: 1, event: barkeeperComparedEvent() }];
    const restored = openSqliteEventStore(':memory:');
    restored.restore(mergeLogs(planFlush(new Map(), published, 0)), 'c'.repeat(40));
    assert.deepEqual(await counted(restored), ['retry: same as yours 1 of 1 times']);
  });

  it('has a plugin skill that runs it with --via plugin', async () => {
    const skill = fileURLToPath(new URL('../../plugin/skills/picks/SKILL.md', import.meta.url));
    assert.ok(existsSync(skill), 'there is no skill plugin/skills/picks/SKILL.md');
    assert.match(readFileSync(skill, 'utf8'), /foedrum picks --via plugin/);
    const context = storeCliContext(holding([]), stopRecipes);
    const result = await runCli(['picks', '--via', 'plugin'], context);
    assert.equal(result.exitCode, 0, result.stderr);
  });
});

describe('foedrum replay of a pick', () => {
  const replayed = async (store: EventStore): Promise<string[]> => {
    const result = await runCli(['replay', '100'], storeCliContext(store, stopRecipes));
    assert.equal(result.exitCode, 0, result.stderr);
    return result.stdout.split('\n');
  };
  const why = 'the failure looks transient';

  it('shows the pick when it was made, and after the answer the pick and the command together', async () => {
    const store = storeAt(failedStop());
    await picked(store, ['retry', '100'], {}, why);
    const then = await replayed(store);
    const made = then.filter((line) => line.includes('barkeeper.picked'));
    assert.equal(made.length, 1, then.join('\n'));
    assert.ok(made[0]?.includes(why), made[0]);
    assert.ok(!then.some((line) => line.includes('barkeeper.compared')), then.join('\n'));
    const elsewhere = { command: 'retry', answer: [], reason: 'of another order' };
    append(store, [barkeeperComparedEvent({ order: { issue: 101 }, picked: elsewhere })]);
    await engineer(store, ['skip', '100']);
    const out = await replayed(store);
    const compared = out.filter((line) => line.includes('barkeeper.compared'));
    assert.equal(compared.length, 1, out.join('\n'));
    for (const part of [why, 'retry', 'skip', 'bea']) {
      assert.ok(compared[0]?.includes(part), `${part} in ${compared[0]}`);
    }
  });

  it('keeps the repository of an order in a target repository in the comparison', async () => {
    const store = storeAt(history({ ordered: { order: webOrder } }));
    fail(store, 'brew');
    await picked(store, ['retry', 'web#100'], inWeb());
    // A comparison of the Brewery's own issue of the same number.
    const elsewhere = { command: 'retry', answer: [], reason: 'of the Brewery’s issue' };
    append(store, [barkeeperComparedEvent({ picked: elsewhere })]);
    await engineer(store, ['retry', 'web#100'], inWeb());
    assert.deepEqual(
      comparedIn(store).at(-1),
      barkeeperComparedEvent({ order: webOrder, by: 'bea', at: ANSWERED }),
    );
    const context = storeCliContext(store, stopRecipes, inWeb());
    const result = await runCli(['replay', 'web#100'], context);
    assert.equal(result.exitCode, 0, result.stderr);
    const compared = result.stdout
      .split('\n')
      .filter((line) => line.includes('barkeeper.compared'));
    assert.equal(compared.length, 1, result.stdout);
    assert.ok(compared[0]?.includes('acme/web'), compared[0]);
  });
});
