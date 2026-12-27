// What happens when the base commit of a recipe's choice cannot be read or comes too late: a
// command refuses, and an intake pass that a wind-down came to routes nothing.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import { runCli } from '../../src/cli/run.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Command } from '../../src/engine/decide.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import {
  createIntake,
  type IntakeNotice,
  type IntakeOptions,
  type TargetTracker,
} from '../../src/engine/intake.ts';
import type { TargetIssue } from '../../src/engine/issue-claims.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import { blockersNotRead } from '../helpers/blockers.ts';
import { cannedGhLogin, MADE_UP_GH, noDenylist } from '../helpers/canned-gh.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { addedByAuthor } from '../helpers/labels-added.ts';
import { config } from '../helpers/serve-brewery.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const now = new Date('2026-12-27T12:00:00.000Z');
const WEB = 'acme/web';
const recipes = fakeRecipes({
  half: fakeRecipe({ steps: ['plan'] }),
  asks: fakeRecipe({ steps: ['choose'], chooses: ['choose'] }),
});
const oneRepository = () =>
  BreweryConfig.parse(
    JSON.parse(config({}, { alias: 'web', intake: { labels: ['foedrum'] } })) as unknown,
  );

describe('foedrum recipe and answer while the base cannot be read', () => {
  let store: EventStore;
  let log: CommandLog;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
  });
  afterEach(() => store.close());

  const accept = (command: Command): void => {
    assert.equal(log.issue(command, now).kind, 'accepted', JSON.stringify(command));
  };
  /** Runs `argv`, which refuses with why the base was not read, and records nothing. */
  const refused = async (argv: readonly string[]): Promise<void> => {
    const before = store.eventsAfter(0).length;
    const context = storeCliContext(store, recipes, {
      config: oneRepository,
      baseOf: async () => {
        throw new Error('GitHub cannot be reached\nat some line');
      },
    });
    const { exitCode, stderr } = await runCli(argv, context);
    assert.notEqual(exitCode, 0);
    assert.match(stderr, /the base of acme\/web could not be read: GitHub cannot be reached\n$/);
    assert.equal(store.eventsAfter(0).length, before);
  };
  const order = { kind: 'order', batchId: '7-1', order: { issue: 7 } } as const;

  it('foedrum recipe chooses nothing', async () => {
    accept(order);
    await refused(['recipe', '7', 'half', 'another way']);
  });

  it('foedrum answer of the recipe question answers nothing', async () => {
    const question = {
      q: 'Which recipe?',
      options: ['half', 'asks'],
      recommended: 'half',
      whyBlocking: 'The order says neither.',
    };
    const choose = { batchId: '7-1', stepId: 'choose', attempt: 1 };
    accept(order);
    accept({
      kind: 'route',
      batchId: '7-1',
      recipe: 'asks',
      reason: 'the label',
      source: 'label',
    });
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({ ...choose, at: now.toISOString() }),
    });
    accept({ kind: 'finish', ...choose, ending: { kind: 'needs_input', questions: [question] } });
    await refused(['answer', '7', 'half']);
  });

  it('foedrum answer of another question is taken', async () => {
    const question = {
      q: 'Keep the old flag?',
      options: ['yes', 'no'],
      recommended: 'yes',
      whyBlocking: 'The order says neither.',
    };
    const plan = { batchId: '7-1', stepId: 'plan', attempt: 1 };
    accept(order);
    accept({
      kind: 'route',
      batchId: '7-1',
      recipe: 'half',
      reason: 'the label',
      source: 'label',
    });
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({ ...plan, at: now.toISOString() }),
    });
    accept({ kind: 'finish', ...plan, ending: { kind: 'needs_input', questions: [question] } });
    const context = storeCliContext(store, recipes, {
      config: oneRepository,
      baseOf: async () => {
        throw new Error('GitHub cannot be reached');
      },
    });
    const { exitCode, stderr } = await runCli(['answer', '7', 'yes'], context);
    assert.equal(exitCode, 0, stderr);
    const answered = store
      .eventsAfter(0)
      .flatMap(({ event }) => (event.type === 'input.received' ? [event.answers] : []));
    assert.deepStrictEqual(answered, [[{ q: question.q, answer: 'yes' }]]);
  });
});

/** A Brewery issue labelled for `half`, ordered, and an intake that reads its base through `baseOf`. */
const labelledOrder = (
  baseOf: (log: CommandLog) => Promise<string>,
  options: Partial<IntakeOptions> = {},
) => {
  const brewery = 'alice/brewery';
  const store = openSqliteEventStore(':memory:');
  const log = createCommandLog({ store, recipes });
  log.issue({ kind: 'order', batchId: '12-1', order: { issue: 12 } }, now);
  const issues: TargetIssue[] = [
    {
      number: 12,
      state: 'open',
      pullRequest: false,
      labels: ['recipe:half'],
      milestone: undefined,
      assignees: [],
      author: 'alice',
      created: '2026-12-27T08:00:00.000Z',
      blockedBy: 0,
      title: 'Add a --json flag',
    },
  ];
  const tracker: TargetTracker = {
    issues: async (repo) => (repo === brewery ? issues : []),
    pullRequest: async () => 'open',
    labelsAdded: addedByAuthor((repo) => (repo === brewery ? issues : [])),
    blockers: blockersNotRead,
  };
  const intake = createIntake({
    log,
    brewery,
    tracker,
    claims: fakeGitHub().host,
    claimant: { brewery, login: 'alice' },
    authors: ['alice'],
    repositories: [],
    breweryRepositories: [{ repo: WEB }],
    capacity: 5,
    clock: () => now,
    baseOf: () => baseOf(log),
    ...options,
  });
  return { store, log, intake };
};

describe('an intake pass a wind-down comes to as it reads the base', () => {
  it('routes nothing', async () => {
    const { store, log, intake } = labelledOrder(async (commands) => {
      commands.issue({ kind: 'wind-down', by: 'ada', via: 'terminal' }, now);
      return '1'.repeat(40);
    });
    await intake.poll();
    assert.notEqual(log.state().windDown, undefined);
    assert.equal(log.state().batches.get('12-1')?.recipe, undefined);
    store.close();
  });
});

describe('an intake pass given up at its deadline as it reads the base', () => {
  it('leaves the order unrouted when the base comes after the deadline', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const reported: IntakeNotice[] = [];
    const { store, log, intake } = labelledOrder(
      async () => {
        t.mock.timers.tick(1000);
        return '1'.repeat(40);
      },
      { deadlineMs: 1000, report: (notice) => reported.push(notice) },
    );
    await intake.poll();
    // What the pass does with the late base settles in the next turns.
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepStrictEqual(
      reported.map((notice) => notice.kind === 'failed' && notice.what),
      ['the pass'],
    );
    assert.equal(log.state().batches.get('12-1')?.recipe, undefined);
    store.close();
  });
});

describe('foedrum recipe for an order of a repository foedrum.jsonc does not list', () => {
  let brewery: TempDir;

  beforeEach(() => {
    brewery = makeTempDir('recorded-base-own');
    mkdirSync(join(brewery.path, '.foedrum'));
    writeFileSync(join(brewery.path, 'foedrum.jsonc'), config());
    writeFileSync(
      join(brewery.path, '.foedrum', 'local.jsonc'),
      JSON.stringify({
        clones: { [WEB]: join(brewery.path, 'web') },
        workRoot: join(brewery.path, 'work'),
      }),
    );
    const writer = openSqliteEventStore(join(brewery.path, '.foedrum', 'index.db'));
    writer.withTransaction((tx) => {
      for (const event of [
        eventBuilders['batch.ordered']({ batchId: '1-1', order: { issue: 1 } }),
        eventBuilders['order.decomposed']({
          batchId: '1-1',
          subOrders: [{ issue: 7, repo: 'nobody/nothing' }],
          dependencies: [],
        }),
        eventBuilders['batch.ordered']({
          batchId: '7-1',
          order: { issue: 7 },
          parentBatchId: '1-1',
        }),
      ]) {
        tx.append(event);
      }
    });
    writer.close();
  });
  afterEach(() => removeTree(brewery.path));

  it('refuses, naming the repository', async () => {
    const { exitCode, stderr } = await cliFromCheckout(
      ['recipe', '7', 'nip', 'a small fix'],
      brewery.path,
      {
        exec: cannedGhLogin(async () => ({ exitCode: 1, stdout: '', stderr: '', output: '' })),
        resolve: (name) => (name === 'gh' ? MADE_UP_GH : `/made-up/bin/${name}`),
        denylist: noDenylist,
        user: () => 'ann',
        env: {},
      },
    );
    assert.notEqual(exitCode, 0);
    assert.match(stderr, /name no clone of nobody\/nothing\n$/);
  });
});

describe('foedrum recipe before any clone of the repository is there', () => {
  let brewery: TempDir;
  const store = () => join(brewery.path, '.foedrum', 'index.db');

  beforeEach(() => {
    brewery = makeTempDir('recorded-base-no-clone');
    mkdirSync(join(brewery.path, '.foedrum'));
    writeFileSync(join(brewery.path, 'foedrum.jsonc'), config());
    writeFileSync(
      join(brewery.path, '.foedrum', 'local.jsonc'),
      JSON.stringify({
        clones: { [WEB]: join(brewery.path, 'web') },
        workRoot: join(brewery.path, 'work'),
      }),
    );
    const writer = openSqliteEventStore(store());
    writer.withTransaction((tx) =>
      tx.append(eventBuilders['batch.ordered']({ batchId: '7-1', order: { issue: 7 } })),
    );
    writer.close();
  });
  afterEach(() => removeTree(brewery.path));

  it('chooses the recipe and records no base', async () => {
    const { exitCode, stderr } = await cliFromCheckout(
      ['recipe', '7', 'nip', 'a small fix'],
      brewery.path,
      {
        exec: cannedGhLogin(async () => ({ exitCode: 1, stdout: '', stderr: '', output: '' })),
        resolve: (name) => (name === 'gh' ? MADE_UP_GH : `/made-up/bin/${name}`),
        denylist: noDenylist,
        user: () => 'ann',
        env: {},
      },
    );
    assert.equal(exitCode, 0, stderr);
    const reader = openSqliteEventStore(store(), { readOnly: true });
    const chosen = reader
      .eventsAfter(0)
      .flatMap(({ event }) => (event.type === 'batch.recipe_chosen' ? [event] : []));
    reader.close();
    assert.deepStrictEqual(
      chosen.map(({ recipe, base }) => [recipe, base]),
      [['nip', undefined]],
    );
  });
});

describe("the driver's read of a base", () => {
  const f = serveFixture();

  it('refuses a repository the Brewery does not have', async () => {
    const { baseOf } = await wireDriver(
      f.setup,
      f.shell(),
      { lock: f.lock },
      { takes: () => false, say: () => {}, report: () => {} },
    );
    await assert.rejects(baseOf('nobody/nothing'), /nobody\/nothing is no repository/);
  });
});
