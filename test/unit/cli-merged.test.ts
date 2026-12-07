// `foedrum merged <issue>... <pull-request>` through runCli: it reads the pull request's
// state through the intake's tracker, as serve reads it, and records through the command log one
// event per sub-order, or nothing when one is refused. An in-memory store and a fake tracker, no
// network.

import assert from 'node:assert/strict';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CliContext, type CliResult, runCli } from '../../src/cli/run.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import type { PullRequestState } from '../../src/engine/issue-claims.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import type { Event } from '../../src/schemas/events.ts';
import { blockersNotRead } from '../helpers/blockers.ts';
import { breweryConfig } from '../helpers/brewery-config.ts';
import { linux } from '../helpers/doctor-facts.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipes } from '../helpers/fake-recipes.ts';
import { subOrderMerged } from '../helpers/sub-order-merged.ts';

const cwd = join(sep, 'work', 'brewery');
const now = new Date('2026-12-06T12:00:00.000Z');
const routeBy = '2026-12-06T13:00:00.000Z';
const byHand = 'https://github.com/acme/web/pull/1489';
const open = 'https://github.com/acme/web/pull/1490';

/** Order #136, split into #144 and #147 in acme/web; #144's one batch was cancelled. */
const split: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '136-1', order: { issue: 136 }, routeBy }),
  eventBuilders['order.decomposed']({
    batchId: '136-1',
    subOrders: [
      { issue: 144, repo: 'acme/web' },
      { issue: 147, repo: 'acme/web' },
    ],
  }),
  eventBuilders['batch.on_tap']({ batchId: '136-1' }),
  eventBuilders['batch.ordered']({
    batchId: '144-1',
    order: { issue: 144 },
    parentBatchId: '136-1',
    routeBy,
  }),
  eventBuilders['batch.cancelled']({ batchId: '144-1', at: routeBy }),
];

describe('foedrum merged (ADR 1496)', () => {
  let store: EventStore;
  let read: string[];
  let applied: string[];
  /** What each call of applyEffects named as waiting. */
  let named: (string | undefined)[];

  beforeEach(() => {
    named = [];
    store = openSqliteEventStore(':memory:');
    store.withTransaction((tx) => {
      for (const event of split) tx.append(event);
    });
    read = [];
    applied = [];
  });
  afterEach(() => store.close());

  /** The pull requests the fake code host knows, by URL; any other is not found, as GitHub's 404. */
  const states: Record<string, PullRequestState> = { [byHand]: 'merged', [open]: 'open' };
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
    queue: () => ({
      tracker: {
        issues: async () => assert.fail('no issue to list'),
        pullRequest: async (url) => {
          read.push(url);
          const state = states[url];
          if (state === undefined) throw new Error(`GitHub answered 404 for ${url}`);
          return state;
        },
        labelsAdded: async () => assert.fail('no label to read'),
        blockers: blockersNotRead,
      },
      login: async () => 'ada',
    }),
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
      .filter(({ type }) => type === 'sub_order.merged');

  it('records each sub-order named as merged in the pull request, and says so', async () => {
    const result = await run(['merged', '144', '#147', byHand]);
    assert.deepEqual(result, {
      exitCode: 0,
      // What applying the close effects said comes last.
      stdout: `#144 merged in ${byHand}\n#147 merged in ${byHand}\neffects of 136-1 applied\n`,
      stderr: '',
    });
    assert.deepEqual(
      recorded().map((event) => ({ ...event, at: '' })),
      [
        { ...subOrderMerged(144, byHand, '136-1'), at: '' },
        { ...subOrderMerged(147, byHand, '136-1'), at: '' },
      ],
    );
    assert.deepEqual(read, [byHand]);
    // The close of their Brewery issues, on the order's batch, goes out before it returns.
    assert.deepEqual(applied, ['136-1']);
  });

  it('refuses a pull request that is not merged, and records nothing', async () => {
    const result = await run(['merged', '144', open]);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /^foedrum merged: .*acme\/web\/pull\/1490 is open, not merged/);
    assert.deepEqual(recorded(), []);
  });

  it('refuses a pull request it cannot read, with what the code host said', async () => {
    const missing = 'https://github.com/acme/web/pull/404';
    const result = await run(['merged', '144', missing]);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /^foedrum merged: cannot read .*pull\/404: GitHub answered 404/);
    assert.deepEqual(recorded(), []);
  });

  it("passes on decide's refusal: the command typed twice records once", async () => {
    assert.equal((await run(['merged', '144', byHand])).exitCode, 0);
    const again = await run(['merged', '144', byHand]);
    assert.equal(again.exitCode, 1);
    assert.match(again.stderr, /^foedrum merged: #144 already merged in /);
    assert.equal(recorded().length, 1);
  });

  it('refuses a pull request on another host than the one gh reads, before it reads it', async () => {
    const elsewhere = 'https://evil.example/acme/web/pull/1489';
    const result = await run(['merged', '144', elsewhere]);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /evil\.example.*not on github\.com/);
    assert.deepEqual(read, []);
    assert.deepEqual(recorded(), []);
  });

  it('refuses a last argument that is no pull request, before it reads anything', async () => {
    const result = await run(['merged', '144', 'https://github.com/acme/web/issues/3']);
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /pull-request.*Must be a pull request URL/);
    assert.deepEqual(read, []);
    assert.deepEqual(recorded(), []);
  });

  it('refuses an issue that is no Brewery issue, before it reads anything', async () => {
    const result = await run(['merged', 'web#144', byHand]);
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /web#144/);
    assert.match(result.stderr, /Must be #<n> or <n> of the Brewery/);
    assert.deepEqual(read, []);
  });

  it('names every argument it is missing, given only the pull request or only an issue', async () => {
    for (const argv of [
      ['merged', byHand],
      ['merged', '144'],
    ]) {
      const result = await run(argv);
      assert.equal(result.exitCode, 2, argv.join(' '));
      assert.match(result.stderr, /missing <issue>\.\.\. <pull-request>/, argv.join(' '));
    }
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
        }),
      );
    });
    assert.equal((await run(['merged', '144', '201', byHand])).exitCode, 0);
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
        }),
      );
    });
    assert.equal((await run(['merged', '144', '201', byHand])).exitCode, 0);
    assert.deepEqual(named, [
      "the issue's close and the order's status comment",
      "the issue's close and the order's status comment",
    ]);
  });

  it('is listed by --help with its issues before its pull request', async () => {
    const help = await run(['--help']);
    assert.match(help.stdout, /^ *merged <issue>\.\.\. <pull-request> +\S/m);
  });
});
