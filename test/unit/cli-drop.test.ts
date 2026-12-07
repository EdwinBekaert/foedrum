// `foedrum drop <issue>... "<why>"` through runCli (ADR 1570): it records through the command log
// one event per sub-order named, or nothing when one is refused, and reads no pull request. An
// in-memory store and a context that fails on any read of the code host, no network.

import assert from 'node:assert/strict';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CliContext, type CliResult, runCli } from '../../src/cli/run.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import type { Event } from '../../src/schemas/events.ts';
import { breweryConfig } from '../helpers/brewery-config.ts';
import { linux } from '../helpers/doctor-facts.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipes } from '../helpers/fake-recipes.ts';
import { subOrderDropped } from '../helpers/sub-order-dropped.ts';

const cwd = join(sep, 'work', 'brewery');
const now = new Date('2026-12-06T12:00:00.000Z');
const routeBy = '2026-12-06T13:00:00.000Z';
const why = 'measured again first; any repeat still worth it becomes its own issue';

/** Order #136, split into #144, #147 in acme/web and #148 in acme/lib; #144's one batch was cancelled. */
const split: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '136-1', order: { issue: 136 }, routeBy }),
  eventBuilders['order.decomposed']({
    batchId: '136-1',
    subOrders: [
      { issue: 144, repo: 'acme/web' },
      { issue: 147, repo: 'acme/web' },
      { issue: 148, repo: 'acme/lib' },
    ],
    dependencies: [],
  }),
  eventBuilders['batch.on_tap']({ batchId: '136-1', pullRequests: [] }),
  eventBuilders['batch.ordered']({
    batchId: '144-1',
    order: { issue: 144 },
    parentBatchId: '136-1',
    routeBy,
  }),
  eventBuilders['batch.cancelled']({ batchId: '144-1', by: 'ada', via: 'terminal', at: routeBy }),
];

describe('foedrum drop (ADR 1570)', () => {
  let store: EventStore;
  let applied: string[];
  /** What each call of applyEffects named as waiting. */
  let named: (string | undefined)[];

  beforeEach(() => {
    named = [];
    store = openSqliteEventStore(':memory:');
    store.withTransaction((tx) => {
      for (const event of split) tx.append(event);
    });
    applied = [];
  });
  afterEach(() => store.close());

  const kept = (): EventStore => ({ ...store, close: () => {} });
  const context = (overrides: Partial<CliContext> = {}): CliContext => ({
    cwd,
    gatherDoctorFacts: async () => linux(),
    openStore: () => kept(),
    openWritableStore: () => kept(),
    recipes: () => fakeRecipes({}),
    brewers: () => ({ brewers: [], step: () => undefined }),
    lenses: () => ({ lenses: [], step: () => undefined }),
    user: () => 'ada',
    surface: 'terminal',
    now: () => now,
    zone: () => 'UTC',
    readKeptBranches: async () => assert.fail('no kept branch to read'),
    resolveRewindCommits: async () => assert.fail('no commit to resolve'),
    config: () =>
      BreweryConfig.parse(
        breweryConfig({ brewery: 'acme/brewery', users: ['ada'], repositories: {} }),
      ),
    claims: () => assert.fail('no claim host to reach'),
    // A person's decision needs no pull request: the code host is never read.
    queue: () => assert.fail('no code host to read'),
    serve: async () => assert.fail('no serve here'),
    brew: async () => assert.fail('no brew here'),
    watch: async () => assert.fail('no watch here'),
    resume: async () => assert.fail('no session to resume'),
    // What the driver of each batch said as it applied its effects.
    applyEffects: async (batchId, waiting) => {
      applied.push(batchId);
      named.push(waiting);
      return [`effects of ${batchId} applied`];
    },
    driverRuns: () => true,
    setupProblems: async () => [],
    init: async () => assert.fail('no init here'),
    version: () => assert.fail('no version here'),
    env: {},
    ...overrides,
  });
  const run = (argv: string[]): Promise<CliResult> => runCli(argv, context());
  const recorded = (): Event[] =>
    store
      .eventsAfter(0)
      .map(({ event }) => event)
      .filter(({ type }) => type === 'sub_order.dropped');

  it('records each sub-order named as dropped, with the reason, and says so', async () => {
    const result = await run(['drop', '148', '#147', why]);
    assert.deepEqual(result, {
      exitCode: 0,
      // What applying the close effects said comes last.
      stdout: `#148 dropped: ${why}\n#147 dropped: ${why}\neffects of 136-1 applied\n`,
      stderr: '',
    });
    assert.deepEqual(
      recorded().map((event) => ({ ...event, at: '' })),
      [
        { ...subOrderDropped(148, why, '136-1'), at: '' },
        { ...subOrderDropped(147, why, '136-1'), at: '' },
      ],
    );
    // The close of their Brewery issues, on the order's batch, goes out before it returns.
    assert.deepEqual(applied, ['136-1']);
  });

  it('records the reason as typed, one argument of words', async () => {
    assert.equal((await run(['drop', '148', 'not worth it'])).exitCode, 0);
    const [record] = recorded();
    assert.equal(record?.type === 'sub_order.dropped' && record.reason, 'not worth it');
  });

  it("applies the closes on each order's batch when the sub-orders named are of two orders", async () => {
    store.withTransaction((tx) => {
      tx.append(
        eventBuilders['batch.ordered']({ batchId: '200-1', order: { issue: 200 }, routeBy }),
      );
      tx.append(
        eventBuilders['order.decomposed']({
          batchId: '200-1',
          subOrders: [{ issue: 201, repo: 'acme/web' }],
          dependencies: [],
        }),
      );
    });
    assert.equal((await run(['drop', '148', '201', why])).exitCode, 0);
    assert.deepEqual(applied, ['136-1', '200-1']);
  });

  it("names the issue's close and the order's status comment as what its effects wait on, for each batch", async () => {
    store.withTransaction((tx) => {
      tx.append(
        eventBuilders['batch.ordered']({ batchId: '200-1', order: { issue: 200 }, routeBy }),
      );
      tx.append(
        eventBuilders['order.decomposed']({
          batchId: '200-1',
          subOrders: [{ issue: 201, repo: 'acme/web' }],
          dependencies: [],
        }),
      );
    });
    assert.equal((await run(['drop', '148', '201', why])).exitCode, 0);
    assert.deepEqual(named, [
      "the issue's close and the order's status comment",
      "the issue's close and the order's status comment",
    ]);
  });

  it('accepts a sub-order whose batch was cancelled', async () => {
    assert.equal((await run(['drop', '144', why])).exitCode, 0);
    assert.equal(recorded().length, 1);
  });

  it('refuses an issue that is no sub-order, and records nothing', async () => {
    const result = await run(['drop', '136', why]);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /^foedrum drop: #136 is no sub-order of a split order/);
    assert.deepEqual(recorded(), []);
    assert.deepEqual(applied, []);
  });

  it('refuses a sub-order with a live batch, with the line that ends it', async () => {
    store.withTransaction((tx) => {
      tx.append(
        eventBuilders['batch.ordered']({
          batchId: '147-1',
          order: { issue: 147 },
          parentBatchId: '136-1',
          routeBy,
        }),
      );
    });
    const result = await run(['drop', '147', why]);
    assert.equal(result.exitCode, 1);
    assert.match(
      result.stderr,
      /^foedrum drop: #147 has a live batch .*: end it first: foedrum cancel 147/,
    );
    assert.deepEqual(recorded(), []);
  });

  it("passes on decide's refusal: the command typed twice records once and applies once", async () => {
    assert.equal((await run(['drop', '148', why])).exitCode, 0);
    const again = await run(['drop', '148', why]);
    assert.equal(again.exitCode, 1);
    assert.match(again.stderr, /^foedrum drop: #148 already dropped/);
    assert.equal(recorded().length, 1);
    assert.deepEqual(applied, ['136-1']);
  });

  it('records none of two sub-orders named when one is refused', async () => {
    const result = await run(['drop', '148', '999', why]);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /^foedrum drop: #999 is no sub-order of a split order/);
    assert.deepEqual(recorded(), []);
    assert.deepEqual(applied, []);
  });

  it('refuses a sub-order dropped already when it is named beside a new one, and records none', async () => {
    assert.equal((await run(['drop', '148', why])).exitCode, 0);
    const result = await run(['drop', '147', '148', 'another reason']);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /#148 already dropped/);
    assert.deepEqual(
      recorded().map((event) => event.type === 'sub_order.dropped' && event.issue),
      [148],
    );
  });

  it('names every argument it is missing, given no reason or no issue', async () => {
    for (const argv of [['drop', '148'], ['drop']]) {
      const result = await run(argv);
      assert.equal(result.exitCode, 2, argv.join(' '));
      assert.match(result.stderr, /missing <issue>\.\.\. <reason>/, argv.join(' '));
    }
    assert.deepEqual(recorded(), []);
  });

  it('refuses a reason that is empty, and records nothing', async () => {
    const result = await run(['drop', '148', '']);
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /invalid <reason>/);
    assert.deepEqual(recorded(), []);
  });

  it('refuses an issue that is no Brewery issue, before it records anything', async () => {
    const result = await run(['drop', 'web#148', why]);
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /web#148/);
    assert.match(result.stderr, /Must be #<n> or <n> of the Brewery/);
    assert.deepEqual(recorded(), []);
  });

  it('is listed by --help with its issues before its reason', async () => {
    const help = await run(['--help']);
    assert.match(help.stdout, /^ *drop <issue>\.\.\. <reason> +\S/m);
  });
});
