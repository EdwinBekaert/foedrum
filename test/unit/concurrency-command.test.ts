// `foedrum concurrency <n> [--checks <n>]` (#1758): writes the counts into the Brewery's foedrum.jsonc
// with its comments and layout kept, after checking that the file still passes its schema with them,
// and `foedrum status` names the count the running serve runs with. Through runCli on a context whose
// file is text in memory; no file is read or written, no process starts.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { fakeRecipes } from '../helpers/fake-recipes.ts';

const checks = '{ "build": null, "typecheck": null, "lint": null, "format": null, "test": null }';
const original = [
  '{',
  '  "brewery": "acme/brewery",',
  '  "users": ["ann"],',
  '  // How many batches brew at once.',
  '  "concurrency": 2, // keep it low while the laptop is busy',
  '  "repositories": {',
  `    "acme/web": { "checks": ${checks} }`,
  '  }',
  '}',
  '',
].join('\n');

describe('foedrum concurrency (#1758)', () => {
  let store: EventStore;
  let text: string;
  let writes: string[];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    text = original;
    writes = [];
  });
  afterEach(() => store.close());

  const run = (argv: string[], file: CliFile | undefined = inMemory()) =>
    runCli(
      argv,
      storeCliContext(store, fakeRecipes({}), file === undefined ? {} : { configFile: file }),
    );
  type CliFile = { read: () => string; write: (text: string) => void };
  const inMemory = (): CliFile => ({
    read: () => text,
    write: (next) => {
      writes.push(next);
      text = next;
    },
  });

  it('writes the new concurrency into foedrum.jsonc, keeping its comments and layout, and says so', async () => {
    assert.deepStrictEqual(await run(['concurrency', '3']), {
      exitCode: 0,
      stdout: 'foedrum.jsonc: concurrency 3\n',
      stderr: '',
    });
    assert.deepStrictEqual(writes, [original.replace('"concurrency": 2,', '"concurrency": 3,')]);
  });

  it('writes checkConcurrency too with --checks, and says both', async () => {
    assert.deepStrictEqual(await run(['concurrency', '3', '--checks', '2']), {
      exitCode: 0,
      stdout: 'foedrum.jsonc: concurrency 3, checkConcurrency 2\n',
      stderr: '',
    });
    assert.equal(writes.length, 1);
    assert.ok(text.includes('// keep it low while the laptop is busy'), text);
    assert.match(text, /"checkConcurrency": 2/);
  });

  it('writes the file once, whole', async () => {
    await run(['concurrency', '4']);
    assert.equal(writes.length, 1);
    assert.ok(writes[0]?.endsWith('\n'));
  });

  for (const [what, argv] of [
    ['a concurrency of 0', ['concurrency', '0']],
    ['a concurrency above 20', ['concurrency', '21']],
    ['a checkConcurrency of 0', ['concurrency', '2', '--checks', '0']],
    ['a checkConcurrency above 20', ['concurrency', '2', '--checks', '21']],
    ['a concurrency that is no whole number', ['concurrency', '2.5']],
    ['a concurrency that is no number', ['concurrency', 'many']],
  ] as const) {
    it(`refuses ${what}, naming it, and writes nothing`, async () => {
      const result = await run([...argv]);
      assert.notEqual(result.exitCode, 0, JSON.stringify(result));
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /^foedrum concurrency: .*(oncurrency|<count>)/);
      assert.deepStrictEqual(writes, []);
      assert.equal(text, original);
    });
  }

  it('refuses a missing count with a usage error, and writes nothing', async () => {
    const result = await run(['concurrency']);
    assert.equal(result.exitCode, 2, JSON.stringify(result));
    assert.match(result.stderr, /^foedrum concurrency: /);
    assert.deepStrictEqual(writes, []);
  });

  it('refuses a foedrum.jsonc that does not pass its schema, naming what is wrong, and writes nothing', async () => {
    text = original.replace('"users": ["ann"],', '"users": ["ann"], "nope": 1,');
    const broken = text;
    const result = await run(['concurrency', '3']);
    assert.equal(result.exitCode, 1, JSON.stringify(result));
    assert.match(result.stderr, /^foedrum concurrency: /);
    assert.match(result.stderr, /nope/);
    assert.deepStrictEqual(writes, []);
    assert.equal(text, broken);
  });

  it('refuses where there is no foedrum.jsonc to write, and writes nothing', async () => {
    const result = await run(['concurrency', '3'], {
      read: () => {
        throw new Error('foedrum.jsonc is missing');
      },
      write: (next) => writes.push(next),
    });
    assert.equal(result.exitCode, 1, JSON.stringify(result));
    assert.match(result.stderr, /foedrum\.jsonc is missing/);
    assert.deepStrictEqual(writes, []);
  });
});

describe('foedrum status and the count serve runs with (#1758)', () => {
  let store: EventStore;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
  });
  afterEach(() => store.close());

  const status = async (served: (() => number | undefined) | undefined): Promise<string> => {
    const now = new Date('2026-10-15T12:00:00.000Z');
    const context = storeCliContext(store, fakeRecipes({}), {
      // A serve drives this Brewery, so no line above the batches says that none does.
      openStore: () => ({ ...store, serveSeen: () => now, close: () => {} }),
      ...(served === undefined ? {} : { servedConcurrency: served }),
    });
    const result = await runCli(['status'], context);
    assert.equal(result.exitCode, 0, JSON.stringify(result));
    return result.stdout;
  };

  it('names the count the running serve runs with, on a line of its own', async () => {
    assert.ok((await status(() => 3)).split('\n').includes('serve runs with concurrency 3'));
  });

  it('names the count serve recorded last: it follows a change of the file', async () => {
    let recorded = 3;
    const lines = (): Promise<string> => status(() => recorded);
    assert.ok((await lines()).includes('serve runs with concurrency 3'));
    recorded = 1;
    assert.ok((await lines()).includes('serve runs with concurrency 1'));
  });

  it('names no count while no serve records one: regression test', async () => {
    assert.doesNotMatch(await status(() => undefined), /serve runs with concurrency/);
    assert.doesNotMatch(await status(undefined), /serve runs with concurrency/);
  });
});
