// `foedrum concurrency` from the Barkeeper, a command of the kind `settings`: it writes
// foedrum.jsonc only under that right or through `foedrum once`, and records what the counts were
// and what they are. From the terminal it is as it was. Through runCli on an in-memory event store
// and a foedrum.jsonc that is text in memory: no file is written and no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { recordedChange } from '../../src/cli/concurrency-config.ts';
import { liveSettings, QUIET_MS } from '../../src/cli/live-settings.ts';
import { type CliContext, type CliResult, runCli } from '../../src/cli/run.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import type { Event } from '../../src/schemas/events.ts';
import { BARKEEPER, eventsOf, grantsOf, REASON } from '../helpers/barkeeper.ts';
import { fromBarkeeper, proposalsStop, stopRecipes, storeAt } from '../helpers/barkeeper-stops.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { fakeSettings } from '../helpers/fake-settings.ts';
import { config, serveInputs } from '../helpers/serve-brewery.ts';

const counted = config({ concurrency: 4, checkConcurrency: 14 });

interface File {
  text: string;
  writes: string[];
  configFile: NonNullable<CliContext['configFile']>;
}

const inMemory = (text = counted): File => {
  const file: File = {
    text,
    writes: [],
    configFile: {
      read: () => file.text,
      write: (next) => {
        file.writes.push(next);
        file.text = next;
      },
    },
  };
  return file;
};

/** `foedrum <argv>` from the Barkeeper, with its reason, on `file`. */
const barkeeper = (store: EventStore, file: File, ...argv: string[]): Promise<CliResult> =>
  fromBarkeeper(store, argv, { configFile: file.configFile });

/** `foedrum <argv>` in the engineer's terminal, on `file`. */
const terminal = (store: EventStore, file: File, ...argv: string[]): Promise<CliResult> =>
  runCli(argv, storeCliContext(store, stopRecipes, { configFile: file.configFile }));

const granted = (): EventStore => storeAt([], grantsOf(['settings']));

const succeeded = (result: CliResult): void => assert.equal(result.exitCode, 0, result.stderr);

const countsIn = (text: string): [unknown, unknown] => {
  const { concurrency, checkConcurrency } = JSON.parse(text) as Record<string, unknown>;
  return [concurrency, checkConcurrency];
};

const decidedIn = (store: EventStore) =>
  eventsOf(store).filter(
    (event): event is Extract<Event, { type: 'barkeeper.decided' }> =>
      event.type === 'barkeeper.decided',
  );

/** The line `foedrum decisions` prints of the one decision that gave `REASON`. */
const decisionLine = async (store: EventStore): Promise<string> => {
  const listed = await runCli(['decisions'], storeCliContext(store, stopRecipes));
  succeeded(listed);
  const lines = listed.stdout.split('\n').filter((line) => line.includes(REASON));
  assert.equal(lines.length, 1, listed.stdout);
  return lines[0] ?? '';
};

describe('foedrum concurrency from the Barkeeper', () => {
  it('is refused until settings is handed over, recorded as refused, and leaves foedrum.jsonc as it was', async () => {
    const store = storeAt([]);
    const file = inMemory();
    const refused = await barkeeper(store, file, 'concurrency', '9');
    assert.equal(refused.exitCode, 1, refused.stdout);
    assert.match(refused.stderr, /\bsettings\b/);
    assert.deepEqual(file.writes, []);
    assert.equal(file.text, counted);
    assert.deepEqual(
      eventsOf(store).map((event) =>
        event.type === 'command.refused'
          ? [event.type, String(event.kind), event.command, event.by, String(event.via)]
          : [event.type],
      ),
      [['command.refused', 'settings', 'concurrency', 'ada', 'barkeeper']],
    );
    succeeded(await terminal(store, file, 'grant', 'settings'));
    succeeded(await barkeeper(store, file, 'concurrency', '9'));
    assert.deepEqual(countsIn(file.text), [9, 14]);
  });

  it('records the old and the new value of both counts, with the reason', async () => {
    const store = granted();
    const file = inMemory();
    succeeded(await barkeeper(store, file, 'concurrency', '9', '--checks', '18'));
    assert.deepEqual(countsIn(file.text), [9, 18]);
    const records = decidedIn(store);
    assert.deepEqual(
      records.map((record) => [
        String(record.kind),
        record.command,
        record.reason,
        record.by,
        String(record.via),
      ]),
      [['settings', 'concurrency', REASON, 'ada', 'barkeeper']],
    );
    const line = await decisionLine(store);
    assert.match(line, /\bconcurrency\b/);
    assert.match(line, /\b4\b[^\n]*\b9\b/);
    assert.match(line, /\b14\b[^\n]*\b18\b/);
  });

  it('records a concurrency of 1 as the old value where foedrum.jsonc names none', async () => {
    const store = granted();
    const file = inMemory(config());
    succeeded(await barkeeper(store, file, 'concurrency', '9'));
    assert.match(await decisionLine(store), /\b1\b[^\n]*\b9\b/);
  });

  it('records as old the counts of the text it edited, when the file changes between two reads', async () => {
    const store = granted();
    const file = inMemory();
    const changed = config({ concurrency: 6, checkConcurrency: 16 });
    let reads = 0;
    const read = (): string => (++reads === 1 ? counted : changed);
    succeeded(
      await barkeeper(
        store,
        { ...file, configFile: { ...file.configFile, read } },
        'concurrency',
        '9',
      ),
    );
    // The checks were not typed, so the text written still holds those of the one it was made of.
    const [written] = file.writes;
    assert.ok(written !== undefined, 'nothing was written');
    const [, checks] = countsIn(written);
    const old = checks === 14 ? 4 : 6;
    assert.match(await decisionLine(store), new RegExp(`\\b${old}\\b[^\\n]*\\b9\\b`));
  });

  it('records no decision when foedrum.jsonc cannot be written', async () => {
    const store = granted();
    let tried = 0;
    const configFile = {
      read: () => counted,
      write: (): void => {
        tried++;
        throw new Error('EACCES: permission denied');
      },
    };
    const result = await fromBarkeeper(store, ['concurrency', '9'], { configFile });
    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.match(result.stderr, /EACCES/);
    assert.equal(tried, 1);
    assert.deepEqual(decidedIn(store), []);
  });

  it('refuses a count the schema does not take, writing and recording nothing', async () => {
    const store = granted();
    const file = inMemory();
    for (const argv of [
      ['concurrency', '0'],
      ['concurrency', '21'],
      ['concurrency', '3, "users": ["eve"]'],
      ['concurrency', '3', '--checks', '21'],
    ]) {
      const result = await barkeeper(store, file, ...argv);
      assert.notEqual(result.exitCode, 0, argv.join(' '));
      assert.match(result.stderr, /<count>|foedrum\.jsonc/, argv.join(' '));
    }
    assert.deepEqual(file.writes, []);
    assert.deepEqual(decidedIn(store), []);
    succeeded(await barkeeper(store, file, 'concurrency', '20'));
  });

  it('needs --reason, and writes nothing without it', async () => {
    const store = granted();
    const file = inMemory();
    const result = await runCli(
      ['concurrency', '9'],
      storeCliContext(store, stopRecipes, { surface: BARKEEPER, configFile: file.configFile }),
    );
    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.match(result.stderr, /--reason/);
    assert.deepEqual(file.writes, []);
  });

  it('is refused in a Brewery with no event store, and writes nothing: regression test', async () => {
    const store = storeAt([]);
    const file = inMemory();
    const result = await fromBarkeeper(store, ['concurrency', '9'], {
      configFile: file.configFile,
      openStore: () => undefined,
      openWritableStore: () => undefined,
    });
    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.deepEqual(file.writes, []);
  });

  it('gives no way to change a right or to accept a house-yeast rule under settings', async () => {
    const store = storeAt(proposalsStop(), grantsOf(['settings']));
    const file = inMemory();
    const count = eventsOf(store).length;
    for (const argv of [
      ['grant', 'retry'],
      ['revoke', 'settings'],
      ['answer', '100', '1'],
      ['skip', '100'],
    ]) {
      const result = await barkeeper(store, file, ...argv);
      assert.notEqual(result.exitCode, 0, argv.join(' '));
    }
    assert.deepEqual(
      eventsOf(store)
        .slice(count)
        .filter(({ type }) => type !== 'command.refused'),
      [],
    );
    succeeded(await barkeeper(store, file, 'concurrency', '9'));
  });

  it('runs through foedrum once without the right, recorded as asked by the engineer', async () => {
    const store = storeAt([]);
    const file = inMemory();
    succeeded(await barkeeper(store, file, 'once', 'concurrency', '9'));
    assert.deepEqual(countsIn(file.text), [9, 14]);
    assert.deepEqual(
      decidedIn(store).map((record) => [String(record.kind), record.command, record.engineerAsked]),
      [['settings', 'concurrency', true]],
    );
    assert.ok(!eventsOf(store).some(({ type }) => type === 'right.granted'));
    const line = await decisionLine(store);
    assert.match(line, /\(once\)/);
    assert.match(line, /\b4\b[^\n]*\b9\b/);
  });
});

/** The four counts of foedrum.jsonc, which the right `settings` covers. */
const FOUR = ['concurrency', 'checkConcurrency', 'openOrders', 'reviewConcurrency'];

const settingsOf = (text: string): Record<string, unknown> =>
  JSON.parse(text) as Record<string, unknown>;

const fourIn = (text: string): unknown[] => FOUR.map((key) => settingsOf(text)[key]);

const allFour = ['concurrency', '9', '--checks', '18', '--open-orders', '7', '--reviews', '4'];

/**
 * A value the schema takes for each setting that is no count, so that nothing but its name can
 * refuse it: a key added to the schema needs its sample here.
 */
const VALUES: Record<string, unknown> = {
  $schema: 'https://example.test/schema.json',
  brewery: 'eve/brewery',
  githubApi: 'https://example.test/api/v3',
  helperConcurrency: 1,
  users: ['eve'],
  barkeeperDecidesReady: false,
  fixBrewers: ['nipper'],
  fixLines: 900,
  lessonRepeats: 3,
  planning: { subOrderLines: 100 },
  agent: 'claude_api',
  barkeeper: { effort: 'full' },
  review: { effort: 'full' },
  pollEvery: '30s',
  isolation: { minimum: 'permissions only' },
  keepAwake: false,
  permissionCeiling: ['run(npm *)'],
  defaultRecipe: 'stout',
  pullRequestRecipe: 'stout',
  barkeeperRecipe: 'stout',
  evaluationRecipe: 'stout',
  sanitizerBrewer: 'cellarman',
  turnedOff: {},
  webAccess: false,
  schedules: [],
  repositories: {},
};

const otherKeys = (): string[] =>
  Object.keys(BreweryConfig.shape).filter((key) => !FOUR.includes(key));

const kebab = (key: string): string =>
  key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

describe('the open orders and the reviews of foedrum concurrency', () => {
  it('the open orders and the reviews are set by the concurrency command and take effect while serve runs', async () => {
    const store = granted();
    const file = inMemory();
    const started = serveSetup(serveInputs({ files: { ...serveInputs().files, config: counted } }));
    assert.ok(started.kind === 'ready', 'serve refused its files');
    let now = 0;
    const watched = fakeSettings({ ...serveInputs().files, config: counted });
    const live = liveSettings(started.setup, watched.settings, () => new Date(now));
    live.watch();
    succeeded(
      await barkeeper(store, file, 'concurrency', '4', '--open-orders', '7', '--reviews', '4'),
    );
    assert.deepEqual(fourIn(file.text), [4, 14, 7, 4]);
    watched.write({ config: file.text });
    now += QUIET_MS;
    const said = live.look().join('\n');
    assert.equal(live.setup().intake.openOrders, 7);
    assert.equal(live.setup().reviewConcurrency, 4);
    assert.match(said, /openOrders[^\n]*\b7\b/);
    assert.match(said, /reviewConcurrency[^\n]*\b4\b/);
  });

  it('records the old and the new value of the open orders and the reviews', async () => {
    const store = granted();
    const file = inMemory(config({ openOrders: 6, reviewConcurrency: 5 }));
    succeeded(
      await barkeeper(store, file, 'concurrency', '4', '--open-orders', '11', '--reviews', '12'),
    );
    const line = await decisionLine(store);
    assert.match(line, /openOrders\b[^\n]*\b6\b[^\n]*\b11\b/);
    assert.match(line, /reviewConcurrency\b[^\n]*\b5\b[^\n]*\b12\b/);
  });

  it('records 3 open orders and 2 reviews as the old values where foedrum.jsonc names none', async () => {
    const store = granted();
    const file = inMemory(config());
    succeeded(
      await barkeeper(store, file, 'concurrency', '4', '--open-orders', '11', '--reviews', '12'),
    );
    const line = await decisionLine(store);
    assert.match(line, /openOrders\b[^\n]*\b3\b[^\n]*\b11\b/);
    assert.match(line, /reviewConcurrency\b[^\n]*\b2\b[^\n]*\b12\b/);
  });

  it('sets the open orders and the reviews from the terminal, recording nothing', async () => {
    const store = storeAt([]);
    const file = inMemory();
    succeeded(await terminal(store, file, ...allFour));
    assert.deepEqual(fourIn(file.text), [9, 18, 7, 4]);
    assert.deepEqual(eventsOf(store), []);
  });

  it('takes 1 to 20 open orders and reviews, and refuses 0 and 21 with nothing written', async () => {
    const store = granted();
    const file = inMemory();
    for (const [option, key] of [
      ['--open-orders', 'openOrders'],
      ['--reviews', 'reviewConcurrency'],
    ] as const) {
      for (const value of ['0', '21']) {
        const refused = await barkeeper(store, file, 'concurrency', '4', option, value);
        assert.notEqual(refused.exitCode, 0, `${option} ${value}`);
        assert.match(refused.stderr, new RegExp(key), `${option} ${value}`);
      }
    }
    assert.deepEqual(file.writes, []);
    assert.deepEqual(decidedIn(store), []);
    succeeded(
      await barkeeper(store, file, 'concurrency', '4', '--open-orders', '1', '--reviews', '20'),
    );
    assert.deepEqual(fourIn(file.text), [4, 14, 1, 20]);
  });

  it('the right for the counts reaches the four counts and no other key of the configuration', async () => {
    const store = granted();
    const file = inMemory();
    succeeded(await barkeeper(store, file, ...allFour));
    assert.deepEqual(fourIn(file.text), [9, 18, 7, 4]);
    const before = settingsOf(counted);
    const after = settingsOf(file.text);
    const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
      (key) => !isDeepStrictEqual(before[key], after[key]),
    );
    assert.deepEqual(changed.sort(), [...FOUR].sort());
    const written = file.writes.length;
    for (const key of otherKeys()) {
      for (const option of new Set([`--${key}`, `--${kebab(key)}`])) {
        const refused = await barkeeper(store, file, 'concurrency', '5', option, '1');
        assert.notEqual(refused.exitCode, 0, option);
      }
    }
    assert.equal(file.writes.length, written);
  });

  it("a key added to the configuration's schema is refused to the Barkeeper", () => {
    type Change = Parameters<typeof recordedChange>[1];
    const edit = (change: Record<string, unknown>) =>
      recordedChange(counted, change as unknown as Change);
    // A value the schema refuses would be refused for itself, whatever the key's name.
    for (const key of otherKeys()) {
      assert.ok(Object.hasOwn(VALUES, key), `write a valid sample of ${key} in VALUES`);
      const sample = { ...settingsOf(counted), [key]: VALUES[key] };
      assert.ok(BreweryConfig.safeParse(sample).success, `the sample of ${key} is not valid`);
    }
    assert.equal(edit({ concurrency: 5, openOrders: 5, reviewConcurrency: 5 }).kind, 'edited');
    // The schema is walked as it is now, so a key added later is tried here with no edit of this test.
    for (const key of [...otherKeys(), 'aKeyAddedLater']) {
      const result = edit({ concurrency: 5, [key]: VALUES[key] ?? 1 });
      assert.equal(result.kind, 'refused', `${key} was written`);
    }
  });
});

describe('foedrum concurrency from the terminal beside the Barkeeper', () => {
  it('writes in a Brewery with no event store: regression test', async () => {
    const store = storeAt([]);
    const file = inMemory();
    const result = await runCli(
      ['concurrency', '9'],
      storeCliContext(store, stopRecipes, {
        configFile: file.configFile,
        openStore: () => undefined,
        openWritableStore: () => undefined,
      }),
    );
    succeeded(result);
    assert.deepEqual(countsIn(file.text), [9, 14]);
  });

  it('records no decision in a Brewery with an event store: regression test', async () => {
    const store = storeAt([]);
    const file = inMemory();
    succeeded(await terminal(store, file, 'concurrency', '9'));
    assert.deepEqual(countsIn(file.text), [9, 14]);
    assert.deepEqual(eventsOf(store), []);
  });
});
