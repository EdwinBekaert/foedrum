// `foedrum` on the Barkeeper's surface, `grant` and `revoke`. Through runCli with an in-memory
// event store and fake collaborators: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type CliContext, type CliResult, runCli } from '../../src/cli/run.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import type { Event } from '../../src/schemas/events.ts';
import { append, BARKEEPER, eventsOf, grantsOf, KINDS, REASON } from '../helpers/barkeeper.ts';
import { failedStop, stopRecipes } from '../helpers/barkeeper-stops.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import {
  commandRefusedEvent,
  eventBuilders,
  recipeChosenBy,
  rightGrantedEvent,
  rightRevokedEvent,
} from '../helpers/events.ts';
import { config } from '../helpers/serve-brewery.ts';

const at = '2026-10-15T12:00:00.000Z';
/** The reason a command of the Barkeeper that changes something is typed with. */
const reason = ['--reason', REASON];

const storeOf = (events: readonly Event[] = []): EventStore => {
  const store = openSqliteEventStore(':memory:');
  append(store, events);
  return store;
};

/** `foedrum <argv>` in the engineer's terminal. */
const terminal = (store: EventStore, ...argv: string[]): Promise<CliResult> =>
  runCli(argv, storeCliContext(store, stopRecipes));

/** `foedrum <argv>` as the Barkeeper types it. */
const barkeeper = (
  store: EventStore,
  argv: readonly string[],
  overrides: Partial<CliContext> = {},
): Promise<CliResult> =>
  runCli(argv, storeCliContext(store, stopRecipes, { surface: BARKEEPER, ...overrides }));

const oneLine = (command: string, mentioning = ''): RegExp =>
  new RegExp(`^foedrum ${command}: [^\\n]*${mentioning}[^\\n]*\\n$`);

const succeeded = (result: CliResult): void => assert.equal(result.exitCode, 0, result.stderr);

const refused = (result: CliResult, line: RegExp): void => {
  assert.notEqual(result.exitCode, 0, result.stdout);
  assert.match(result.stderr, line);
};

const laneOf = (store: EventStore) => fold(eventsOf(store)).batches.get('b1')?.lane;

const rightEvents = (store: EventStore): Event[] =>
  eventsOf(store).filter(({ type }) => String(type).startsWith('right.'));

describe('a command of the Barkeeper with no right', () => {
  it('a command of the Barkeeper of a kind the engineer did not hand over is refused', async () => {
    const store = storeOf(failedStop());
    const before = laneOf(store);
    const count = eventsOf(store).length;
    const result = await barkeeper(store, ['retry', '100', ...reason]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, oneLine('retry'));
    assert.deepEqual(eventsOf(store).slice(count), [
      commandRefusedEvent({ kind: 'retry', command: 'retry', batchId: 'b1', by: 'ada', at }),
    ]);
    assert.equal(before?.kind, 'stuck');
    assert.deepEqual(laneOf(store), before);
  });

  it("a right taken back counts from the Barkeeper's next command", async () => {
    const store = storeOf();
    succeeded(await terminal(store, 'grant', 'pause'));
    succeeded(await barkeeper(store, ['pause', '--all', ...reason]));
    succeeded(await terminal(store, 'revoke', 'pause'));
    refused(await barkeeper(store, ['continue', '--all', ...reason]), oneLine('continue'));
    const [last] = eventsOf(store).slice(-1);
    assert.equal(last?.type, commandRefusedEvent().type);
  });
});

describe('the rights are the engineer’s alone', () => {
  it('the Barkeeper cannot hand itself a right', async () => {
    const store = storeOf();
    succeeded(await terminal(store, 'grant', 'plan'));
    const held = rightEvents(store);
    refused(await barkeeper(store, ['grant', 'retry']), oneLine('grant'));
    refused(await barkeeper(store, ['grant']), oneLine('grant'));
    refused(await barkeeper(store, ['revoke', 'plan']), oneLine('revoke'));
    assert.deepEqual(rightEvents(store), held);
  });
});

/** The line `foedrum grant <name>` refuses with, which records nothing. */
const grantRefusal = async (name: string): Promise<string> => {
  const store = storeOf();
  const result = await terminal(store, 'grant', name);
  refused(result, oneLine('grant', `\\b${name}\\b`));
  assert.deepEqual(eventsOf(store), []);
  return result.stderr;
};

/** `foedrum grant <name>` is refused with `why`, the reason of that name alone. */
const refusedWithWhy = async (name: string, why: RegExp): Promise<void> => {
  assert.match(await grantRefusal(name), why);
};

describe('what can not be handed over', () => {
  it('a refused push, a sanitize stop and a merge cannot be handed over', async () => {
    await refusedWithWhy('push', /\bsecret\b/);
    await refusedWithWhy('sanitize', /\bbrewer read\b/);
    await refusedWithWhy('merge', /\bcode host\b/);
  });

  it('grant refuses the name rights, with why', async () => {
    await refusedWithWhy('rights', /\bevery right\b/);
  });

  it('grant refuses a name that is no kind of right, and records nothing', async () => {
    await grantRefusal('nonsense');
  });

  it("grant also refuses proposals, changed-issue and outside-facts, and says that they stay the engineer's", async () => {
    for (const name of ['proposals', 'changed-issue', 'outside-facts']) {
      assert.match(await grantRefusal(name), /the engineer['’]s/);
    }
  });
});

describe('foedrum grant and revoke', () => {
  it('hands over each kind and records who, from where and when', async () => {
    const store = storeOf();
    for (const kind of KINDS) succeeded(await terminal(store, 'grant', kind));
    assert.deepEqual(
      eventsOf(store),
      KINDS.map((kind) => rightGrantedEvent({ kind, at })),
    );
  });

  it('takes a right back and records who, from where and when', async () => {
    const store = storeOf(grantsOf(['skip']));
    succeeded(await terminal(store, 'revoke', 'skip', '--via', 'plugin'));
    assert.deepEqual(eventsOf(store).slice(1), [
      rightRevokedEvent({ kind: 'skip', via: 'plugin', at }),
    ]);
  });

  it('`foedrum grant` with no kind lists every kind, whether it is handed over, by whom and since when', async () => {
    const store = storeOf([
      rightGrantedEvent({ kind: 'plan', by: 'bea', at: '2026-10-12T12:00:00.000Z' }),
      rightGrantedEvent({
        kind: 'rewind',
        by: 'cas',
        via: 'plugin',
        at: '2026-10-13T12:00:00.000Z',
      }),
      rightGrantedEvent({ kind: 'gate', by: 'dee', at: '2026-10-11T12:00:00.000Z' }),
      rightRevokedEvent({ kind: 'gate', by: 'dee', at: '2026-10-14T12:00:00.000Z' }),
    ]);
    const count = eventsOf(store).length;
    const result = await terminal(store, 'grant');
    succeeded(result);
    const lines = result.stdout.split('\n');
    const lineOf = (kind: string): string =>
      lines.find((line) => new RegExp(`^\\s*${kind}\\b`).test(line)) ??
      assert.fail(`no line of ${kind}:\n${result.stdout}`);
    assert.match(lineOf('plan'), /\bbea\b/);
    assert.match(lineOf('plan'), /2026-10-12/);
    assert.match(lineOf('rewind'), /\bcas\b/);
    assert.match(lineOf('rewind'), /2026-10-13/);
    for (const kind of KINDS.filter((each) => each !== 'plan' && each !== 'rewind')) {
      assert.doesNotMatch(lineOf(kind), /\b(bea|cas|dee)\b|\d{4}-\d{2}-\d{2}/);
    }
    assert.equal(eventsOf(store).length, count);
  });
});

describe('--as and --via on the Barkeeper’s surface', () => {
  it('the Barkeeper cannot pass --as', async () => {
    for (const argv of [
      ['retry', '100', '--as', 'engineer'],
      ['stuck', '--as', 'engineer'],
    ]) {
      const store = storeOf(failedStop());
      const count = eventsOf(store).length;
      const result = await barkeeper(store, argv);
      assert.equal(result.exitCode, 2, argv.join(' '));
      assert.match(result.stderr, oneLine(argv[0] ?? '', '--as'));
      assert.equal(eventsOf(store).length, count);
    }
  });

  it('refuses --via to the Barkeeper, so it cannot be recorded as the terminal or the plugin', async () => {
    for (const argv of [
      ['grant', 'retry', '--via', 'terminal'],
      ['retry', '100', '--via', 'plugin'],
      ['stuck', '--via', 'terminal'],
    ]) {
      const store = storeOf(failedStop());
      const count = eventsOf(store).length;
      const result = await barkeeper(store, argv);
      assert.equal(result.exitCode, 2, argv.join(' '));
      assert.match(result.stderr, oneLine(argv[0] ?? '', '--via'));
      assert.equal(eventsOf(store).length, count);
    }
  });
});

/** Every collaborator of a command notes in `calls` that it was reached, and fails it. */
const reaching = (calls: string[]): Partial<CliContext> => {
  const reach = (name: string) => (): never => {
    calls.push(name);
    throw new Error(`${name} was reached`);
  };
  return {
    openStore: reach('openStore'),
    openWritableStore: reach('openWritableStore'),
    recipes: reach('recipes'),
    config: reach('config'),
    configFile: { read: reach('configFile.read'), write: reach('configFile.write') },
    claims: reach('claims'),
    queue: reach('queue'),
    pullRequests: reach('pullRequests'),
    gatherDoctorFacts: reach('gatherDoctorFacts'),
    resolveRewindCommits: reach('resolveRewindCommits'),
    setupProblems: reach('setupProblems'),
    driverRuns: reach('driverRuns'),
    applyEffects: reach('applyEffects'),
    brew: reach('brew'),
    watch: reach('watch'),
    resume: reach('resume'),
    init: reach('init'),
    serve: reach('serve'),
  };
};

const REFUSED: readonly (readonly string[])[] = [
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
  ['init'],
  ['concurrency', '3'],
  ['serve'],
];

describe('the commands that are no kind', () => {
  for (const argv of REFUSED) {
    const [name = ''] = argv;
    it(`refuses ${name} to the Barkeeper before it reads or writes anything`, async () => {
      const store = storeOf();
      // `serve` is handed its collaborator's error rather than turning it into a result.
      const fromTerminal: string[] = [];
      await runCli(argv, storeCliContext(store, stopRecipes, reaching(fromTerminal))).catch(
        () => undefined,
      );
      assert.notDeepEqual(fromTerminal, [], `${argv.join(' ')} reaches nothing from the terminal`);
      const calls: string[] = [];
      const result = await barkeeper(store, argv, reaching(calls)).catch(() => undefined);
      assert.deepEqual(calls, []);
      assert.ok(result, `${name} threw`);
      refused(result, oneLine(name));
    });
  }
});

/** A batch of Brewery issue `issue` that ended cancelled. */
const cancelled = (issue: number): Event[] => [
  eventBuilders['batch.ordered']({ batchId: 'b2', order: { issue }, routeBy: at }),
  recipeChosenBy.label({ batchId: 'b2', recipe: 'asks', reason: 'label' }),
  eventBuilders['batch.cancelled']({ batchId: 'b2', at }),
];

/** A batch of Brewery issue `issue` that is on tap. */
const onTap = (issue: number): Event[] => {
  const attempt = { batchId: 'b2', stepId: 'taste', attempt: 1 };
  return [
    eventBuilders['batch.ordered']({ batchId: 'b2', order: { issue }, routeBy: at }),
    recipeChosenBy.label({ batchId: 'b2', recipe: 'nip', reason: 'label' }),
    eventBuilders['step.scheduled']({ ...attempt, deadlineAt: at }),
    eventBuilders['step.started']({ ...attempt, at }),
    eventBuilders['step.finished']({ ...attempt, at }),
    eventBuilders['batch.on_tap']({ batchId: 'b2' }),
  ];
};

describe('recipe from the Barkeeper on an issue with no live batch', () => {
  // With an intake, so nothing but the surface keeps a target issue from being claimed.
  const brewery = BreweryConfig.parse(
    JSON.parse(config({}, { alias: 'web', intake: { labels: ['foedrum'] } })),
  );
  const cases: [string, Event[], string][] = [
    ['a target issue with no batch', [], 'web#7'],
    ['a Brewery issue with no batch', [], '#7'],
    ['a Brewery issue whose batch was cancelled', cancelled(7), '#7'],
    ['a Brewery issue whose batch is on tap', onTap(7), '#7'],
  ];
  for (const [name, events, target] of cases) {
    it(`is refused before anything is claimed or ordered: ${name}`, async () => {
      const store = storeOf([...failedStop(), ...events, ...grantsOf(['recipe'])]);
      const claimed: string[] = [];
      const overrides: Partial<CliContext> = {
        config: () => brewery,
        claims: () => {
          claimed.push('claims');
          throw new Error('the claim host was reached');
        },
      };
      const count = eventsOf(store).length;
      const argv = ['recipe', target, 'nip', 'smaller', ...reason];
      const result = await barkeeper(store, argv, overrides);
      assert.deepEqual(claimed, []);
      refused(result, oneLine('recipe'));
      assert.deepEqual(
        eventsOf(store)
          .slice(count)
          .filter(({ type }) => type !== commandRefusedEvent().type),
        [],
      );
      succeeded(await barkeeper(store, ['recipe', '100', 'nip', 'smaller', ...reason], overrides));
    });
  }
});

describe('what the Barkeeper reads', () => {
  it('answers status, stuck and replay with no right, while it refuses a retry', async () => {
    const store = storeOf(failedStop());
    for (const argv of [['status'], ['stuck'], ['replay', '100']]) {
      succeeded(await barkeeper(store, argv));
    }
    refused(await barkeeper(store, ['retry', '100', ...reason]), oneLine('retry'));
  });
});
