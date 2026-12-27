// `foedrum note`: what the Barkeeper records and prints, what it is refused, and that a note
// changes no batch. Through runCli on an in-memory event store: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type CliContext, type CliResult, runCli } from '../../src/cli/run.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { mergeLogs, planFlush } from '../../src/engine/state-branch.ts';
import type { Event } from '../../src/schemas/events.ts';
import { append, BARKEEPER, eventsOf, schemaTakes } from '../helpers/barkeeper.ts';
import { asks, at, history, recipes, storeOf } from '../helpers/barkeeper-stands.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { barkeeperNotedEvent } from '../helpers/events.ts';

const context = (store: EventStore, overrides: Partial<CliContext> = {}): CliContext =>
  storeCliContext(store, recipes, overrides);

/** `foedrum <args>` from the Barkeeper, as typed. */
const typed = (
  store: EventStore,
  args: readonly string[],
  overrides: Partial<CliContext> = {},
): Promise<CliResult> => runCli([...args], context(store, { surface: BARKEEPER, ...overrides }));

/** `foedrum note <text>` from the Barkeeper, which is accepted. */
const notes = async (store: EventStore, text: string): Promise<void> => {
  const result = await typed(store, ['note', text]);
  assert.equal(result.exitCode, 0, result.stderr);
};

/** `foedrum note` from the Barkeeper, which exits 0. */
const listed = async (store: EventStore, overrides: Partial<CliContext> = {}): Promise<string> => {
  const result = await typed(store, ['note'], overrides);
  assert.equal(result.exitCode, 0, result.stderr);
  return result.stdout;
};

const holding = (events: readonly Event[]): EventStore => {
  const store = openSqliteEventStore(':memory:');
  append(store, events);
  return store;
};

describe('foedrum note', () => {
  it('records a note of the Barkeeper with no right handed over', async () => {
    const store = holding(history());
    const count = eventsOf(store).length;
    await notes(store, 'ask about the cache');
    assert.deepEqual(eventsOf(store).slice(count), [
      barkeeperNotedEvent({ text: 'ask about the cache', at }),
    ]);
  });

  it('is refused from the terminal and the plugin with one line, with a text or without', async () => {
    for (const args of [['note', 'ask about the cache'], ['note']]) {
      for (const via of [[], ['--via', 'plugin']]) {
        const store = holding([...history(), barkeeperNotedEvent()]);
        const count = eventsOf(store).length;
        const result = await runCli([...args, ...via], context(store));
        const typedAs = [...args, ...via].join(' ');
        assert.equal(result.exitCode, 1, `${typedAs}: ${result.stderr}`);
        assert.match(result.stderr, /^foedrum note: [^\n]*Barkeeper[^\n]*\n$/, typedAs);
        assert.equal(result.stdout, '', typedAs);
        assert.equal(eventsOf(store).length, count, typedAs);
      }
    }
  });

  it('prints the newest 30 notes, newest first, one just recorded included, and records nothing', async () => {
    // 31 older notes, in no order of their days.
    const older = Array.from({ length: 31 }, (_, i) => ((i * 7) % 31) + 1).map((n) => {
      const day = new Date(Date.UTC(2026, 7, 31 + n, 12)).toISOString();
      return barkeeperNotedEvent({ text: `open point ${String(n).padStart(2, '0')}`, at: day });
    });
    const store = holding([...history(), ...older]);
    await notes(store, 'recorded just now');
    const count = eventsOf(store).length;
    const out = await listed(store);
    assert.deepEqual(out.match(/recorded just now|open point \d\d/g), [
      'recorded just now',
      ...Array.from({ length: 29 }, (_, i) => `open point ${String(31 - i).padStart(2, '0')}`),
    ]);
    assert.equal(eventsOf(store).length, count);
  });

  it('prints of two notes of one time the one later in the log first', async () => {
    const store = holding(
      ['noted before', 'noted after'].map((text) => barkeeperNotedEvent({ text })),
    );
    assert.deepEqual((await listed(store)).match(/noted (before|after)/g), [
      'noted after',
      'noted before',
    ]);
  });

  it('prints a note after the time it was recorded', async () => {
    const note = { text: 'ask about the cache', at: '2026-09-03T08:15:00.000Z' };
    const store = holding([barkeeperNotedEvent(note)]);
    assert.match(await listed(store), /2026-09-03[^\n]*08:15[^\n]*ask about the cache/);
  });

  it('prints one line and exits 0 where there is no note, with a store or with none yet', async () => {
    const store = holding(history());
    for (const overrides of [{}, { openStore: () => undefined }]) {
      assert.match(await listed(store, overrides), /^[^\n]+\n$/);
    }
  });

  it('keeps the text of a note on its one line, with no terminal codes', async () => {
    const store = holding([
      barkeeperNotedEvent({ text: 'one point\nsecond part\u2028third \u001b[2Jpart' }),
    ]);
    const out = await listed(store);
    const lines = out.split(/\r\n|[\n\r\u2028\u2029]/).filter((line) => line.includes('one point'));
    assert.equal(lines.length, 1, out);
    for (const part of ['second part', 'third']) assert.ok(lines[0]?.includes(part), out);
    assert.ok(!out.includes('\u001b'), 'a terminal code gets through');
  });

  it('refuses a note that looks like a secret, and does not repeat it', async () => {
    const store = holding(history());
    await notes(store, 'the key is in the vault');
    const count = eventsOf(store).length;
    // Built at run time: written out, it would be refused by the commit secret scan.
    const shaped = ['ghp', 'a1B2'.repeat(9)].join('_');
    const result = await typed(store, ['note', `the key is ${shaped}`]);
    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.match(result.stderr, /secret/i);
    assert.ok(!`${result.stdout}${result.stderr}`.includes(shaped), 'the refusal repeats it');
    assert.equal(eventsOf(store).length, count);
  });

  it('records a note of 300 characters whole and refuses one of 301', async () => {
    const store = holding(history());
    const longest = `${'ab '.repeat(100).slice(0, 299)}z`;
    await notes(store, longest);
    const count = eventsOf(store).length;
    assert.deepEqual(eventsOf(store).at(-1), barkeeperNotedEvent({ text: longest, at }));
    const result = await typed(store, ['note', `${longest}z`]);
    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.match(result.stderr, /^[^\n]*300[^\n]*\n$/);
    assert.equal(eventsOf(store).length, count);
  });

  it('refuses a blank note and records nothing', async () => {
    const store = holding(history());
    const count = eventsOf(store).length;
    const result = await typed(store, ['note', '   ']);
    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.match(result.stderr, /^foedrum note: [^\n]+\n$/);
    assert.equal(eventsOf(store).length, count);
  });

  it('changes no batch', async () => {
    const store = storeOf();
    asks(store, 'brew');
    const before = fold(eventsOf(store)).batches;
    await notes(store, 'the cache question waits');
    assert.equal(eventsOf(store).at(-1)?.type as string, 'barkeeper.noted');
    assert.deepEqual(fold(eventsOf(store)).batches, before);
  });

  it('lists a note published to the state branch after a restore', async () => {
    const note = barkeeperNotedEvent({ text: 'kept on the state branch' });
    schemaTakes([note]);
    const restored = openSqliteEventStore(':memory:');
    restored.restore(mergeLogs(planFlush(new Map(), [{ id: 1, event: note }], 0)), 'c'.repeat(40));
    assert.match(await listed(restored), /kept on the state branch/);
  });
});
