// `foedrum once <command>`, which the Barkeeper types on the engineer's word: what it runs without
// the right, what stays the engineer's, and what it records. Through runCli on an in-memory event
// store: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import type { Event } from '../../src/schemas/events.ts';
import { BARKEEPER, eventsOf, grantsOf, REASON } from '../helpers/barkeeper.ts';
import {
  accepts,
  attemptEvents,
  barkeeper,
  decisions,
  fail,
  history,
  PLAN_TIP,
  refuses,
  rewindTo,
  storeOf,
} from '../helpers/barkeeper-stands.ts';
import {
  barkeeperAdds,
  batchIn,
  changedStop,
  failedStop,
  fromBarkeeper,
  heldProofStop,
  planStop,
  planWithFact,
  proposalsStop,
  pushStop,
  sanitizeStop,
  stopRecipes,
  storeAt,
} from '../helpers/barkeeper-stops.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { githubToken } from '../helpers/order-secrets.ts';
import { config } from '../helpers/serve-brewery.ts';

const at = '2026-10-15T12:00:00.000Z';

/** The command of the Barkeeper is refused, saying `why`, and records nothing. */
const refusedFor = async (
  store: EventStore,
  argv: readonly string[],
  why: RegExp,
): Promise<void> => {
  const count = eventsOf(store).length;
  const result = await fromBarkeeper(store, argv);
  assert.notEqual(result.exitCode, 0, `${argv.join(' ')} was accepted: ${result.stdout}`);
  assert.match(result.stderr, why, argv.join(' '));
  assert.equal(eventsOf(store).length, count, argv.join(' '));
};

const decidedIn = (events: readonly Event[]) =>
  events.find((event) => event.type === 'barkeeper.decided');

describe('a command through foedrum once', () => {
  it('runs a command of a kind not handed over, recorded as asked by the engineer and typed by the Barkeeper', async () => {
    const store = storeAt(failedStop());
    const { added } = await barkeeperAdds(store, ['once', 'retry', '100']);
    assert.ok(
      added.some(
        (event) => event.type === 'batch.resumed' && event.action === 'retry' && event.by === 'ada',
      ),
    );
    assert.ok(!added.some(({ type }) => type === 'command.refused'));
    const record = decidedIn(added);
    assert.ok(record?.type === 'barkeeper.decided', 'no record of the decision');
    assert.deepEqual(
      [record.command, record.by, String(record.via), record.reason],
      ['retry', 'ada', 'barkeeper', REASON],
    );
    // The same command under a right is recorded apart: nobody asked for that one.
    const granted = storeAt(failedStop(), grantsOf(['retry']));
    const byRight = decidedIn((await barkeeperAdds(granted, ['retry', '100'])).added);
    assert.ok(byRight);
    assert.notDeepStrictEqual(record, byRight);
  });

  it('grants no right: the same command without it is refused right after', async () => {
    const store = storeAt(history());
    fail(store, 'brew');
    await accepts(store, ['once', 'retry', '100']);
    fail(store, 'brew');
    const result = await barkeeper(store, ['retry', '100']);
    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.match(result.stderr, /no right retry/);
    assert.ok(!eventsOf(store).some(({ type }) => type === 'right.granted'));
  });

  const engineers: readonly (readonly [string, () => Event[], string[], Event['type']])[] = [
    ['answers a list of proposals', proposalsStop, ['answer', '100', '1'], 'input.received'],
    ['skips a list of proposals', proposalsStop, ['skip', '100'], 'batch.resumed'],
    ['continues at a changed issue', changedStop, ['answer', '100', 'continue'], 'order.approved'],
    ['continues a held proof', heldProofStop, ['answer', '100', 'continue'], 'proof.approved'],
    [
      'approves a plan whose sub-orders carry facts',
      () => planStop(planWithFact()),
      ['approve', '100'],
      'batch.approved',
    ],
  ];
  for (const [name, events, argv, recorded] of engineers) {
    it(`${name}, since the engineer then decides`, async () => {
      const store = storeAt(events());
      const { added } = await barkeeperAdds(store, ['once', ...argv]);
      assert.ok(
        added.some(({ type }) => type === recorded),
        added.map(({ type }) => type).join(' '),
      );
      assert.ok(decidedIn(added), 'no record of the decision');
    });
  }

  it('records an answer to a list of proposals as questions, and a skip of one as skip', async () => {
    const recorded: string[] = [];
    for (const argv of [
      ['answer', '100', '1'],
      ['skip', '100'],
    ]) {
      const { added } = await barkeeperAdds(storeAt(proposalsStop()), ['once', ...argv]);
      const record = decidedIn(added);
      assert.ok(record?.type === 'barkeeper.decided', 'no record of the decision');
      recorded.push(`${record.command}: ${record.kind}`);
    }
    assert.deepEqual(recorded, ['answer: questions', 'skip: skip']);
  });

  it('is refused from the terminal and the plugin, saying whose it is', async () => {
    for (const via of [[], ['--via', 'plugin']]) {
      const store = storeAt(failedStop());
      const count = eventsOf(store).length;
      const argv = ['once', 'retry', '100', ...via];
      const result = await runCli(argv, storeCliContext(store, stopRecipes));
      assert.notEqual(result.exitCode, 0, argv.join(' '));
      assert.match(result.stderr, /Barkeeper/, argv.join(' '));
      assert.equal(eventsOf(store).length, count, argv.join(' '));
    }
  });

  it('still needs --reason', async () => {
    for (const reason of [[], ['--reason', '  ']]) {
      const store = storeAt(failedStop());
      const count = eventsOf(store).length;
      const result = await runCli(
        ['once', 'retry', '100', ...reason],
        storeCliContext(store, stopRecipes, { surface: BARKEEPER }),
      );
      assert.notEqual(result.exitCode, 0, result.stdout);
      assert.match(result.stderr, /--reason/);
      assert.equal(eventsOf(store).length, count);
    }
  });

  it('takes no --as or --via, before or after the command behind it', async () => {
    const typed: readonly (readonly [string[], RegExp])[] = [
      [['once', 'retry', '100', '--as', 'engineer'], /--as/],
      [['once', 'retry', '100', '--via', 'terminal'], /--via/],
      [['once', '--via', 'terminal', 'retry', '100'], /--via/],
    ];
    for (const [argv, why] of typed) {
      await refusedFor(storeAt(failedStop()), argv, why);
    }
  });

  it('is read only as the first word after foedrum', async () => {
    const store = storeAt(failedStop());
    const count = eventsOf(store).length;
    for (const argv of [
      ['retry', '100', 'once'],
      ['retry', 'once', '100'],
      ['once', 'once', 'retry', '100'],
    ]) {
      const result = await fromBarkeeper(store, argv);
      assert.notEqual(result.exitCode, 0, argv.join(' '));
      assert.equal(eventsOf(store).length, count, argv.join(' '));
    }
    await barkeeperAdds(store, ['once', 'retry', '100']);
  });
});

describe('what foedrum once cannot do', () => {
  it('records nothing of a word behind it that looks like a secret: regression test', async () => {
    const argv = ['once', 'recipe', '100', 'nip', githubToken()];
    await refusedFor(storeAt(failedStop()), argv, /looks like a secret/);
  });

  it('refuses allow on a refused push', async () => {
    await refusedFor(
      storeAt(pushStop()),
      ['once', 'answer', '100', 'allow', 'a', 'build', 'output'],
      /secret scan stopped/,
    );
  });

  it('refuses continue at a sanitize stop', async () => {
    await refusedFor(
      storeAt(sanitizeStop()),
      ['once', 'answer', '100', 'continue'],
      /brewer read what the scan found/,
    );
  });

  it('refuses keep at a sanitize stop', async () => {
    await refusedFor(
      storeAt(sanitizeStop()),
      ['once', 'answer', '100', 'keep'],
      /brewer read what the scan found/,
    );
  });

  it('refuses grant and revoke', async () => {
    const store = storeAt([], grantsOf(['plan']));
    await refusedFor(store, ['once', 'grant', 'retry'], /\bgrant\b/);
    await refusedFor(store, ['once', 'grant'], /\bgrant\b/);
    await refusedFor(store, ['once', 'revoke', 'plan'], /\brevoke\b/);
  });

  it('refuses every command the table refuses', async () => {
    const commands: readonly string[][] = [
      ['order', '#5'],
      ['pr', 'web#5'],
      ['brew', '100'],
      ['mash', '#5'],
      ['lauter', '100'],
      ['resume', '100'],
      ['takeover', '100'],
      ['stop', '#5'],
      ['wind-down'],
      ['rank', '#5', '1'],
      ['merged', '5', 'https://github.com/acme/web/pull/1'],
      ['drop', '5', 'not needed'],
      ['notify', 'test'],
      ['init'],
      ['serve'],
    ];
    for (const argv of commands) {
      const [name = ''] = argv;
      const store = storeAt(failedStop());
      const count = eventsOf(store).length;
      const result = await runCli(
        ['once', ...argv],
        storeCliContext(store, stopRecipes, {
          surface: BARKEEPER,
          serve: async () => assert.fail('serve was reached'),
        }),
      );
      assert.notEqual(result.exitCode, 0, argv.join(' '));
      assert.match(result.stderr, new RegExp(`Barkeeper[^\\n]*\\b${name}\\b`), argv.join(' '));
      assert.equal(eventsOf(store).length, count, argv.join(' '));
    }
  });

  it('refuses a rewind to a commit that is not the batch’s own', async () => {
    const store = storeOf();
    fail(store, 'brew');
    const count = eventsOf(store).length;
    const result = await barkeeper(store, ['once', ...rewindTo('plan', 'f'.repeat(40))]);
    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.match(result.stderr, /no commit of this batch's attempts/);
    assert.equal(eventsOf(store).length, count);
  });
});

/** A batch of Brewery issue `issue` that ended cancelled. */
const cancelled = (issue: number): Event[] => [
  eventBuilders['batch.ordered']({ batchId: 'b2', order: { issue }, routeBy: at }),
  recipeChosenBy.label({ batchId: 'b2', recipe: 'asks', reason: 'label' }),
  eventBuilders['batch.cancelled']({ batchId: 'b2', at }),
];

/** A batch of Brewery issue `issue` that is on tap. */
const onTap = (issue: number): Event[] => [
  eventBuilders['batch.ordered']({ batchId: 'b2', order: { issue }, routeBy: at }),
  recipeChosenBy.label({ batchId: 'b2', recipe: 'nip', reason: 'label' }),
  ...attemptEvents('taste', 1, undefined, {}, 'b2'),
  eventBuilders['batch.on_tap']({ batchId: 'b2' }),
];

describe('foedrum once recipe on an issue with no live batch', () => {
  // With an intake, so nothing but the surface keeps a target issue from being claimed.
  const brewery = BreweryConfig.parse(
    JSON.parse(config({}, { alias: 'web', intake: { labels: ['foedrum'] } })),
  );
  const cases: [string, Event[], string, string][] = [
    ['with no batch and a recipe other than nip', [], 'web#7', 'asks'],
    ['whose batch was cancelled', cancelled(7), '#7', 'nip'],
    ['whose batch is on tap', onTap(7), '#7', 'nip'],
  ];
  for (const [name, events, target, recipe] of cases) {
    it(`is refused before anything is claimed or ordered: an issue ${name}`, async () => {
      const store = storeAt([...failedStop(), ...events]);
      const claimed: string[] = [];
      const count = eventsOf(store).length;
      const result = await fromBarkeeper(store, ['once', 'recipe', target, recipe, 'smaller'], {
        config: () => brewery,
        claims: () => {
          claimed.push('claims');
          throw new Error('the claim host was reached');
        },
      });
      assert.notEqual(result.exitCode, 0, result.stdout);
      assert.match(result.stderr, /\b(batch|nip)\b/);
      assert.deepEqual(claimed, []);
      assert.equal(eventsOf(store).length, count);
    });
  }
});

describe('foedrum once and what a person decided', () => {
  it('may undo a person’s decision', async () => {
    const store = storeOf();
    decisions.retried(store);
    fail(store, 'brew');
    await refuses(store, ['cancel', '100'], /retried/);
    await accepts(store, ['once', 'cancel', '100']);
    assert.equal(batchIn(store).lane.kind, 'cancelled');
  });

  it('may rewind past the work a person’s decision held', async () => {
    const store = storeOf();
    decisions.retried(store);
    fail(store, 'brew');
    await refuses(store, rewindTo('plan', PLAN_TIP), /retried/);
    await accepts(store, ['once', ...rewindTo('plan', PLAN_TIP)]);
    assert.ok(eventsOf(store).some(({ type }) => type === 'batch.rewound'));
  });

  it('is not taken for a secret by the commit hash of its rewind', async () => {
    // Built at run time, in the shape of a commit hash that reads as a key anywhere else.
    const hexed = 'c0de'.repeat(10);
    const store = storeOf([
      eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 }, routeBy: at }),
      recipeChosenBy.router({ batchId: 'b1', recipe: 'all' }),
      ...attemptEvents('plan', 1, undefined, { from: hexed, tip: hexed }),
    ]);
    fail(store, 'brew');
    await accepts(store, ['once', ...rewindTo('plan', hexed)]);
    assert.ok(eventsOf(store).some(({ type }) => type === 'batch.rewound'));
  });

  it('leaves what it did standing as a person’s decision', async () => {
    const store = storeOf();
    fail(store, 'brew');
    await accepts(store, ['once', 'retry', '100']);
    fail(store, 'brew');
    const count = eventsOf(store).length;
    const result = await barkeeper(store, ['cancel', '100']);
    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.match(result.stderr, /\bada retried the step\b/);
    assert.equal(eventsOf(store).length, count);
  });

  it('leaves its pause standing as a person’s', async () => {
    const store = storeOf();
    await accepts(store, ['once', 'pause', '100']);
    const count = eventsOf(store).length;
    const result = await barkeeper(store, ['continue', '100']);
    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.match(result.stderr, /\bada paused it\b/);
    assert.equal(eventsOf(store).length, count);
  });
});

describe('foedrum decisions and once', () => {
  it('shows which decisions went through once', async () => {
    const store = storeAt(failedStop(), grantsOf(['pause']));
    const asked = await fromBarkeeper(store, ['once', 'retry', '100'], {}, 'you told me to');
    assert.equal(asked.exitCode, 0, asked.stderr);
    const own = await fromBarkeeper(store, ['pause', '100'], {}, 'the queue is long');
    assert.equal(own.exitCode, 0, own.stderr);
    const listed = await runCli(['decisions'], storeCliContext(store, stopRecipes));
    assert.equal(listed.exitCode, 0, listed.stderr);
    const lineWith = (text: string): string =>
      listed.stdout.split('\n').find((line) => line.includes(text)) ??
      assert.fail(`no line with ${text}:\n${listed.stdout}`);
    assert.match(lineWith('you told me to'), /\bonce\b/);
    assert.doesNotMatch(lineWith('the queue is long'), /\bonce\b/);
  });
});
