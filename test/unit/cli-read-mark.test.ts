// The mark of a command that reads or changes the Brewery, through runCli with fake facts, an
// in-memory event store and a mark that records when it begins and ends: where the command reads
// the store, and what it prints, against the mark. Drawing is in wait-mark.test.ts, the terminal
// in cli-main-read-mark.test.ts.

import assert from 'node:assert/strict';
import { join, sep } from 'node:path';
import { describe, it } from 'node:test';
import { type CliContext, type CliResult, runCli } from '../../src/cli/run.ts';
import type { WaitMark } from '../../src/cli/wait-mark.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import type { Event } from '../../src/schemas/events.ts';
import { breweryConfig } from '../helpers/brewery-config.ts';
import { linux } from '../helpers/doctor-facts.ts';
import { eventBuilders } from '../helpers/events.ts';

const cwd = join(sep, 'work', 'brewery');
const D1 = '2026-10-15T10:00:00.000Z';

/** A foedrum.jsonc with room for every order, so no limit line comes above the board. */
const roomy = (): BreweryConfig =>
  ({
    ...BreweryConfig.parse(breweryConfig({ repositories: {} })),
    openOrders: 20,
  }) as BreweryConfig;

const context = (overrides: Partial<CliContext> = {}): CliContext => ({
  cwd,
  gatherDoctorFacts: async () => linux(),
  openStore: () => undefined,
  openWritableStore: () => undefined,
  recipes: () => ({ find: () => undefined }),
  brewers: () => assert.fail('no brewer files to read'),
  lenses: () => assert.fail('no lens files to read'),
  user: () => 'ada',
  surface: 'terminal',
  now: () => new Date(D1),
  zone: () => 'UTC',
  readKeptBranches: async () => assert.fail('no kept branch to read'),
  resolveRewindCommits: async () => assert.fail('no commit to resolve'),
  config: roomy,
  claims: () => assert.fail('no claim host to reach'),
  queue: () => assert.fail('no queue to read'),
  serve: async () => assert.fail('no serve here'),
  brew: async () => assert.fail('no brew here'),
  watch: async () => assert.fail('no watch here'),
  resume: async () => assert.fail('no session to resume'),
  applyEffects: async () => [],
  driverRuns: () => true,
  setupProblems: async () => [],
  init: async () => assert.fail('no init here'),
  version: () => assert.fail('no version here'),
  env: {},
  ...overrides,
});

const ordered: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 } }),
];

// The fold refuses it: an attempt that was never scheduled starts.
const invalidLog: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 } }),
  eventBuilders['step.started']({ batchId: '11-1', stepId: 'plan' }),
];

/**
 * A Brewery of `events` (default one batch), as a store that logs what a command asks of it:
 * `read` for each read of the events, `show` for each read a command makes to print its answer,
 * and the mark's `begin` and `end`, in the order they happen.
 */
const traced = (events: readonly Event[] = ordered) => {
  const log: string[] = [];
  const words: string[] = [];
  const inner = openSqliteEventStore(':memory:');
  inner.withTransaction((tx) => {
    for (const event of events) tx.append(event);
  });
  const store: EventStore = {
    ...inner,
    eventsAfter: (id) => {
      log.push('read');
      return inner.eventsAfter(id);
    },
    serveSeen: () => {
      log.push('show');
      return new Date(D1);
    },
    batchLeases: (at) => {
      log.push('show');
      return inner.batchLeases(at);
    },
  };
  const mark: WaitMark = async <T>(said: string, call: () => Promise<T>): Promise<T> => {
    log.push('begin');
    words.push(said);
    try {
      return await call();
    } finally {
      log.push('end');
    }
  };
  /** How deep in a mark each read and each answer's read is, and how many marks are still open. */
  const depths = () => {
    let depth = 0;
    const reads: number[] = [];
    const shows: number[] = [];
    for (const entry of log) {
      if (entry === 'begin') depth++;
      else if (entry === 'end') depth--;
      else if (entry === 'read') reads.push(depth);
      else shows.push(depth);
    }
    return { reads, shows, open: depth };
  };
  return { log, words, store, mark, depths };
};

const READS = [['status'], ['status', '12'], ['stuck'], ['replay', '12']];
const CHANGES = [['cancel', '12']];

describe('a command that reads the Brewery, with a mark', () => {
  for (const argv of READS) {
    it(`draws the mark of foedrum ${argv.join(' ')} before it reads the events, and has it cleared before it answers`, async () => {
      const { log, words, store, mark, depths } = traced();
      const result = await runCli(argv, context({ openStore: () => store, mark }));
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(log[0], 'begin');
      const { reads, shows, open } = depths();
      assert.ok(reads.length > 0, 'it read the events');
      assert.deepEqual(
        reads.filter((depth) => depth !== 1),
        [],
        `reads outside the mark: ${log.join(' ')}`,
      );
      assert.deepEqual(
        shows.filter((depth) => depth !== 0),
        [],
        `answered under the mark: ${log.join(' ')}`,
      );
      assert.equal(open, 0, `a mark left open: ${log.join(' ')}`);
      assert.equal(words.length > 0 && words.every((said) => /^[^\n]{1,40}$/.test(said)), true);
    });
  }

  it('clears the mark before the fold’s refusal of the log is returned, as one line', async () => {
    const { log, store, mark } = traced(invalidLog);
    const result = await runCli(['stuck'], context({ openStore: () => store, mark }));
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^foedrum stuck: Invalid event log at event 1 [^\n]+\n$/);
    assert.deepEqual(log, ['begin', 'read', 'end']);
  });
});

describe('a command that changes the Brewery, with a mark', () => {
  for (const argv of CHANGES) {
    it(`draws the mark of foedrum ${argv.join(' ')} before it reads the events, and has it cleared before it answers`, async () => {
      const { log, words, store, mark, depths } = traced();
      const result = await runCli(argv, context({ openWritableStore: () => store, mark }));
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(log[0], 'begin');
      const { reads, open } = depths();
      assert.equal(reads[0], 1, `the first read is outside the mark: ${log.join(' ')}`);
      assert.equal(open, 0, `a mark left open: ${log.join(' ')}`);
      assert.equal(words.length > 0 && words.every((said) => /^[^\n]{1,40}$/.test(said)), true);
    });
  }

  it('clears the mark before the fold’s refusal of the log is returned, as one line', async () => {
    const { log, store, mark } = traced(invalidLog);
    const result = await runCli(
      ['cancel', '11'],
      context({ openWritableStore: () => store, mark }),
    );
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^foedrum cancel: Invalid event log at event 1 [^\n]+\n$/);
    assert.equal(log[0], 'begin');
    assert.equal(log.at(-1), 'end');
  });
});

/** `count` more batches after batch 12, ordered one after another, so the fold of the log has real work. */
const crowded = (count: number): Event[] => [
  ...ordered,
  ...Array.from({ length: count }, (_, n) =>
    eventBuilders['batch.ordered']({ batchId: `${100 + n}-1`, order: { issue: 100 + n } }),
  ),
];

/**
 * A mark that counts the turns the event loop takes while its call runs: a timer that moves the
 * real mark turns only when the call hands the loop back, and a read and fold that never does
 * leave the mark still. `turns` has the count of each call that was marked.
 */
const turning = () => {
  const turns: number[] = [];
  const mark: WaitMark = async <T>(_said: string, call: () => Promise<T>): Promise<T> => {
    let count = 0;
    let running = true;
    const turn = (): void => {
      if (!running) return;
      count++;
      setImmediate(turn);
    };
    setImmediate(turn);
    try {
      return await call();
    } finally {
      running = false;
      turns.push(count);
    }
  };
  return { mark, turns };
};

describe('a command that reads or changes the Brewery, over a store that takes long to fold', () => {
  const MANY = 2_000;

  it('hands the event loop back at least three times while foedrum replay 12 reads and folds it', async () => {
    const { store } = traced(crowded(MANY));
    const { mark, turns } = turning();
    const result = await runCli(['replay', '12'], context({ openStore: () => store, mark }));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(turns.length > 0, 'the read was marked');
    assert.ok(Math.max(...turns) >= 3, `the loop turned ${turns.join(', ')} times`);
  });

  it('hands the event loop back at least three times while foedrum cancel 12 reads and folds it', async () => {
    const { store } = traced(crowded(MANY));
    const { mark, turns } = turning();
    const result = await runCli(
      ['cancel', '12'],
      context({ openWritableStore: () => store, mark }),
    );
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(turns.length > 0, 'the change was marked');
    assert.ok(Math.max(...turns) >= 3, `the loop turned ${turns.join(', ')} times`);
  });
});

describe('a command that reads or changes the Brewery, with the mark it was given', () => {
  const answered = async (argv: string[], withMark: boolean): Promise<CliResult> => {
    const { store, mark } = traced();
    return runCli(
      argv,
      context({
        openStore: () => store,
        openWritableStore: () => store,
        ...(withMark ? { mark } : {}),
      }),
    );
  };

  for (const argv of [...READS, ...CHANGES]) {
    it(`prints the same for foedrum ${argv.join(' ')} as without a mark: regression test`, async () => {
      const marked = await answered(argv, true);
      const plain = await answered(argv, false);
      assert.equal(plain.exitCode, 0, plain.stderr);
      assert.deepEqual(marked, plain);
    });
  }

  it('puts nothing of the mark in what a command returns on standard error: regression test', async () => {
    const result = await answered(['status'], true);
    assert.equal(result.stderr, '');
  });
});

describe('the answer of a command that changes the Brewery, with a mark', () => {
  it('is built from reads made after the mark ended, and the only read under it is the first', async () => {
    const { log, store, mark } = traced();
    const result = await runCli(
      ['cancel', '12'],
      context({ openWritableStore: () => store, mark }),
    );
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout, /12/, 'the command answered');
    const ended = log.indexOf('end');
    assert.deepEqual(
      log.slice(0, ended + 1),
      ['begin', 'read', 'end'],
      `the mark holds one read of the store: ${log.join(' ')}`,
    );
    assert.ok(
      log.slice(ended + 1).includes('read'),
      `the answer reads the store again once the mark ended: ${log.join(' ')}`,
    );
  });
});

describe('a command that does not read the Brewery, with a mark', () => {
  it('draws none for foedrum doctor: regression test', async () => {
    const { log, mark } = traced();
    const result = await runCli(['doctor'], context({ mark }));
    assert.equal(result.exitCode, 0);
    assert.deepEqual(log, []);
  });
});
