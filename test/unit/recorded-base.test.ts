// The commit of the base a batch of one repository records as its recipe is chosen: who reads it,
// what keeps it, what records it anew, and the first attempt that starts at it. The real state
// machine, intake, commands and driver; GitHub, git, the worktree manager and the merge are fakes.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { runBrew } from '../../src/cli/brew.ts';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import { runCli } from '../../src/cli/run.ts';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import { type BaseMerge, baseMergeKey } from '../../src/engine/base-merge.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Command, Ending } from '../../src/engine/decide.ts';
import type { DriverOptions } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { createIntake, type IntakeNotice, type TargetTracker } from '../../src/engine/intake.ts';
import type { TargetIssue } from '../../src/engine/issue-claims.ts';
import { askedOf } from '../../src/engine/shelf.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { recordedKey } from '../../src/engine/stocktake-record.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import type { Event } from '../../src/schemas/events.ts';
import { grantsOf } from '../helpers/barkeeper.ts';
import { fromBarkeeper, stopRecipes, storeAt } from '../helpers/barkeeper-stops.ts';
import { blockersNotRead } from '../helpers/blockers.ts';
import { brewFixture, request } from '../helpers/brew-fixture.ts';
import { cannedGhLogin, MADE_UP_GH, noDenylist } from '../helpers/canned-gh.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { behave } from '../helpers/fake-brewer-runner.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import {
  FAKE_COMMIT,
  type FakeWorktrees,
  fakeWorktreeMerge,
  fakeWorktrees,
} from '../helpers/fake-worktrees.ts';
import { handDrivenRun, succeeded } from '../helpers/hand-driven.ts';
import { addedByAuthor } from '../helpers/labels-added.ts';
import { written } from '../helpers/nip-issue.ts';
import { config } from '../helpers/serve-brewery.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const now = new Date('2026-12-27T12:00:00.000Z');
const APP = 'acme/app';
const SITE = 'acme/site';
const repositories = [{ repo: APP }, { repo: SITE }];
/** The base's commit as the recipe is chosen, and as it is at a later choice. */
const FIRST = '1'.repeat(40);
const LATER = '2'.repeat(40);
const TIP = '3'.repeat(40);

const recipes = fakeRecipes({
  half: fakeRecipe({ steps: ['plan'] }),
  built: fakeRecipe({ steps: ['implement', 'review'], pullRequests: [] }),
  fixed: fakeRecipe({
    steps: ['implement', 'check'],
    checks: ['check'],
    routes: { check: { failed: 'implement' } },
    maxRounds: 2,
    pullRequests: [],
  }),
  asks: fakeRecipe({ steps: ['choose'], chooses: ['choose'] }),
  merged: fakeRecipe({ steps: ['implement'], merges: ['implement'], pullRequests: [] }),
});

const person = { by: 'ada', via: 'terminal' } as const;
const plan: AttemptRef = { batchId: 'b1', stepId: 'plan', attempt: 1 };
const implement: AttemptRef = { batchId: 'b1', stepId: 'implement', attempt: 1 };
const broken: Ending = { kind: 'failed', retryable: false, reason: 'it cannot be done' };

const ordered = { kind: 'order', batchId: 'b1', order: { issue: 1, repo: APP } } as const;
const routed = (recipe: string, base: string): Command => ({
  kind: 'route',
  batchId: 'b1',
  recipe,
  reason: 'the label',
  source: 'label',
  base,
});
const chosen = (recipe: string, base: string): Command => ({
  kind: 'recipe',
  batchId: 'b1',
  recipe,
  reason: 'another way',
  ...person,
  base,
});

describe('the base commit a batch records as its recipe is chosen', () => {
  let store: EventStore;
  let log: CommandLog;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
  });
  afterEach(() => store.close());

  const accept = (command: Command): void => {
    const decision = log.issue(command, now);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  const recorded = (): string | undefined => askedOf(log.state(), 'b1', repositories).commit;
  const record = (event: Extract<Command, { kind: 'record' }>['event']): void =>
    accept({ kind: 'record', event });
  /** Starts `ref` in a worktree of the repository at `commit`, and ends it with `ending`. */
  const ran = (ref: AttemptRef, ending: Ending, commit = FIRST, tip?: string): void => {
    const worktree = { repo: APP, path: `/work/${ref.stepId}`, branch: 'foedrum/b1', commit };
    record(eventBuilders['step.started']({ ...ref, at: now.toISOString(), worktree }));
    accept({ kind: 'finish', ...ref, ending, ...(tip === undefined ? {} : { tip }) });
  };
  const start = (recipe: string): void => {
    accept(ordered);
    accept(routed(recipe, FIRST));
  };

  it('is the one a route of its order gives', () => {
    start('half');
    assert.equal(recorded(), FIRST);
  });

  it("is the one a person's choice of a recipe gives", () => {
    accept(ordered);
    accept(chosen('half', FIRST));
    assert.equal(recorded(), FIRST);
  });

  it('is the one the answer that chooses the recipe gives', () => {
    start('asks');
    const question = {
      q: 'Which recipe?',
      options: ['half', 'built'],
      recommended: 'half',
      whyBlocking: 'The order says neither.',
    };
    ran(
      { batchId: 'b1', stepId: 'choose', attempt: 1 },
      {
        kind: 'needs_input',
        questions: [question],
      },
    );
    const answers = [{ q: question.q, answer: 'half' }];
    accept({ kind: 'answer', batchId: 'b1', answers, ...person, base: LATER });
    assert.equal(log.state().batches.get('b1')?.recipe?.name, 'half');
    assert.equal(recorded(), LATER);
  });

  it('stays through a retry', () => {
    start('built');
    ran(implement, broken);
    accept({ kind: 'retry', batchId: 'b1', ...person });
    assert.equal(log.state().batches.get('b1')?.lane.kind, 'brewing');
    assert.equal(recorded(), FIRST);
  });

  it('stays through a fix round', () => {
    start('fixed');
    ran(implement, succeeded, FIRST, TIP);
    ran({ batchId: 'b1', stepId: 'check', attempt: 1 }, broken, TIP);
    assert.ok(log.state().batches.get('b1')?.steps.get('implement')?.attempts.has(2));
    assert.equal(recorded(), FIRST);
  });

  it('stays through a merge of the base', () => {
    start('merged');
    const key = effectKey.encode(baseMergeKey(implement));
    record(eventBuilders['effect.applied']({ key, result: { base: LATER, merged: TIP } }));
    assert.equal(recorded(), FIRST);
  });

  it('is the base as it is then when the recipe is chosen again with nothing committed', () => {
    start('built');
    ran(implement, broken);
    accept(chosen('half', LATER));
    assert.equal(recorded(), LATER);
  });

  it('is the base as it is then after a step that succeeded and committed nothing', () => {
    start('built');
    ran(implement, succeeded, FIRST, FIRST);
    ran({ batchId: 'b1', stepId: 'review', attempt: 1 }, broken);
    accept(chosen('half', LATER));
    assert.equal(recorded(), LATER);
  });

  it('stays when the recipe is chosen again after a step committed', () => {
    start('built');
    ran(implement, succeeded, FIRST, TIP);
    ran({ batchId: 'b1', stepId: 'review', attempt: 1 }, broken, TIP);
    accept(chosen('half', LATER));
    assert.equal(log.state().batches.get('b1')?.recipe?.name, 'half');
    assert.equal(recorded(), FIRST);
  });

  it('stays when the recipe is chosen again after a step committed and then failed', () => {
    start('built');
    ran(implement, broken, FIRST, TIP);
    accept(chosen('half', LATER));
    assert.equal(log.state().batches.get('b1')?.recipe?.name, 'half');
    assert.equal(recorded(), FIRST);
  });

  /** Starts `built` while the repository's own files count, with a switch to turn them off. */
  const startedCounting = (): { count: boolean } => {
    const files = { count: true };
    log = createCommandLog({ store, recipes: { ...recipes, projectFiles: () => files.count } });
    start('built');
    return files;
  };

  it("keeps that the repository's files count when the recipe is chosen again after a step committed", () => {
    const files = startedCounting();
    ran(implement, succeeded, FIRST, TIP);
    ran({ batchId: 'b1', stepId: 'review', attempt: 1 }, broken, TIP);
    files.count = false;
    accept(chosen('half', LATER));
    assert.equal(log.state().batches.get('b1')?.recipe?.name, 'half');
    assert.equal(log.state().batches.get('b1')?.projectFiles, true);
  });

  it("records anew whether the repository's files count when the recipe is chosen again with nothing committed", () => {
    const files = startedCounting();
    ran(implement, broken);
    files.count = false;
    accept(chosen('half', LATER));
    assert.equal(log.state().batches.get('b1')?.projectFiles, false);
  });

  it("records anew whether the repository's files count when the base is the same as before", () => {
    const files = startedCounting();
    ran(implement, broken);
    files.count = false;
    accept(chosen('half', FIRST));
    assert.equal(log.state().batches.get('b1')?.projectFiles, false);
  });

  it('records none when a batch that committed with no base recorded gets another recipe', () => {
    accept(ordered);
    accept({ kind: 'route', batchId: 'b1', recipe: 'built', reason: 'the label', source: 'label' });
    ran(implement, succeeded, FIRST, TIP);
    ran({ batchId: 'b1', stepId: 'review', attempt: 1 }, broken, TIP);
    const tree = log.state().batches.get('b1')?.taskTree;
    assert.equal(tree?.kind, 'attempt');
    accept(chosen('half', LATER));
    assert.equal(log.state().batches.get('b1')?.recipe?.name, 'half');
    assert.equal(recorded(), undefined);
    assert.deepStrictEqual(log.state().batches.get('b1')?.taskTree, tree);
  });
});

describe('a real intake pass: the base commit its route records', () => {
  const brewery = 'alice/brewery';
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
  const tips = new Map([
    [APP, FIRST],
    [SITE, LATER],
  ]);
  const tipOf = async (repo: string): Promise<string> =>
    tips.get(repo) ?? assert.fail(`no repository ${repo}`);

  /**
   * One pass of a Brewery of `of` that reads the Brewery issues `numbers`, each labelled with the
   * recipe half.
   */
  const poll = async (
    numbers: readonly number[],
    {
      of = repositories,
      baseOf = tipOf,
      report,
    }: {
      of?: readonly { repo: string }[];
      baseOf?: (repo: string) => Promise<string>;
      report?: (notice: IntakeNotice) => void;
    } = {},
  ): Promise<void> => {
    const issues: TargetIssue[] = numbers.map((number) => ({
      number,
      state: 'open',
      pullRequest: false,
      labels: ['recipe:half'],
      milestone: undefined,
      assignees: [],
      author: 'alice',
      created: '2026-12-27T08:00:00.000Z',
      blockedBy: 0,
      title: 'Add a --json flag',
    }));
    const tracker: TargetTracker = {
      issues: async (repo) => (repo === brewery ? issues : []),
      pullRequest: async () => 'open',
      labelsAdded: addedByAuthor((repo) => (repo === brewery ? issues : [])),
      blockers: blockersNotRead,
    };
    await createIntake({
      log,
      brewery,
      tracker,
      claims: fakeGitHub().host,
      claimant: { brewery, login: 'alice' },
      authors: ['alice'],
      repositories: of.map(({ repo }) => ({
        repo,
        alias: repo.slice('acme/'.length),
        filter: { labels: ['foedrum'] },
      })),
      breweryRepositories: of,
      capacity: 5,
      clock: () => now,
      baseOf,
      ...(report === undefined ? {} : { report }),
    }).poll();
  };
  /** The order of `repo`'s issue `issue`, whose Brewery issue is `number`. */
  const orderedFrom = (batchId: string, repo: string, issue: number, number: number): void => {
    accept({ kind: 'order', batchId, order: { issue, repo } });
    const key = effectKey.encode({ batchId, effect: 'order.issue' });
    accept({ kind: 'record', event: eventBuilders['effect.applied']({ key, result: number }) });
  };

  it("routes an order with the base commit of the order's own repository", async () => {
    orderedFrom('site-7', SITE, 7, 12);
    await poll([12]);
    assert.equal(log.state().batches.get('site-7')?.recipe?.name, 'half');
    assert.equal(askedOf(log.state(), 'site-7', repositories).commit, LATER);
  });

  it('records the base commit for an order that names no repository in a Brewery of one', async () => {
    const only = [{ repo: APP }];
    accept({ kind: 'order', batchId: '12-1', order: { issue: 12 } });
    await poll([12], { of: only });
    assert.equal(log.state().batches.get('12-1')?.recipe?.name, 'half');
    assert.equal(askedOf(log.state(), '12-1', only).commit, FIRST);
  });

  it('leaves an order whose base cannot be read unrouted, says so, and goes on', async () => {
    orderedFrom('site-7', SITE, 7, 12);
    orderedFrom('app-8', APP, 8, 13);
    const notices: IntakeNotice[] = [];
    await poll([12, 13], {
      baseOf: async (repo) => {
        if (repo === SITE) throw new Error('GitHub cannot be reached');
        return tipOf(repo);
      },
      report: (notice) => notices.push(notice),
    });
    assert.equal(log.state().batches.get('site-7')?.recipe, undefined);
    assert.equal(askedOf(log.state(), 'app-8', repositories).commit, FIRST);
    const failures = notices.flatMap((notice) =>
      notice.kind === 'failed' ? [String(notice.error)] : [],
    );
    assert.match(failures.join('\n'), /GitHub cannot be reached/);
  });

  it('records no base commit for an order with no single repository: regression test', async () => {
    accept({ kind: 'order', batchId: '12-1', order: { issue: 12 } });
    await poll([12]);
    const choices = store
      .eventsAfter(0)
      .map(({ event }) => event)
      .filter((event: Event) => event.type === 'batch.recipe_chosen');
    assert.deepStrictEqual(
      choices.map((event) => Object.keys(event).filter((field) => field === 'base')),
      [[]],
    );
  });
});

/** The one repository of the Brewery the commands below run in. */
const WEB = 'acme/web';
/** The commit the remote has for its base as a command chooses a recipe. */
const NOW = '8'.repeat(40);
const webOnly = [{ repo: WEB }];
const oneRepository = () =>
  BreweryConfig.parse(
    JSON.parse(config({}, { alias: 'web', intake: { labels: ['foedrum'] } })) as unknown,
  );
const baseOfWeb = async (repo: string): Promise<string> =>
  repo === WEB ? NOW : assert.fail(`no repository ${repo}`);
/** The fake of a push whose remote has `main` at NOW. */
const pushAtNow = () =>
  fakeBranchPush({
    baseTip: async (name) => (name === 'main' ? NOW : assert.fail(`no branch ${name}`)),
  });

describe('foedrum recipe and answer: the base commit their choice records', () => {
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
  const run = async (argv: readonly string[]): Promise<void> => {
    const context = storeCliContext(store, recipes, { config: oneRepository, baseOf: baseOfWeb });
    const { exitCode, stderr } = await runCli(argv, context);
    assert.equal(exitCode, 0, stderr);
  };
  const order = { kind: 'order', batchId: '7-1', order: { issue: 7 } } as const;

  it('foedrum recipe records the commit the base is at as it runs', async () => {
    accept(order);
    await run(['recipe', '7', 'half', 'another way']);
    assert.equal(log.state().batches.get('7-1')?.recipe?.name, 'half');
    assert.equal(askedOf(log.state(), '7-1', webOnly).commit, NOW);
  });

  it('foedrum answer of the recipe question records the commit the base is at as it runs', async () => {
    const question = {
      q: 'Which recipe?',
      options: ['half', 'built'],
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
      base: FIRST,
    });
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({ ...choose, at: now.toISOString() }),
    });
    accept({
      kind: 'finish',
      ...choose,
      ending: { kind: 'needs_input', questions: [question] },
    });
    await run(['answer', '7', 'half']);
    assert.equal(log.state().batches.get('7-1')?.recipe?.name, 'half');
    assert.equal(askedOf(log.state(), '7-1', webOnly).commit, NOW);
  });
});

describe('recipe nip from the Barkeeper: the base commit it records', () => {
  it('records the commit the base is at as it orders the issue', async () => {
    const store = storeAt([], grantsOf(['nipper']));
    const { exitCode, stderr } = await fromBarkeeper(
      store,
      ['recipe', 'web#7', 'nip', 'a small fix'],
      {
        config: oneRepository,
        nipIssue: async () => written(),
        claims: () => fakeGitHub().host,
        baseOf: baseOfWeb,
      },
    );
    assert.equal(exitCode, 0, stderr);
    const state = createCommandLog({ store, recipes: stopRecipes }).state();
    assert.equal(state.batches.get('web-7')?.recipe?.name, 'nip');
    assert.equal(askedOf(state, 'web-7', webOnly).commit, NOW);
    store.close();
  });
});

describe('foedrum recipe from the checkout: the base commit it reads from git', () => {
  let brewery: TempDir;
  let store: string;
  let clone: string;

  beforeEach(() => {
    brewery = makeTempDir('recorded-base-cli');
    store = join(brewery.path, '.foedrum', 'index.db');
    clone = join(brewery.path, 'clones', 'web');
    mkdirSync(join(brewery.path, '.foedrum'));
    mkdirSync(clone, { recursive: true });
    writeFileSync(join(brewery.path, 'foedrum.jsonc'), config());
    writeFileSync(
      join(brewery.path, '.foedrum', 'local.jsonc'),
      JSON.stringify({ clones: { [WEB]: clone }, workRoot: join(brewery.path, 'work') }),
    );
    const writer = openSqliteEventStore(store);
    writer.withTransaction((tx) =>
      tx.append(eventBuilders['batch.ordered']({ batchId: '7-1', order: { issue: 7 } })),
    );
    writer.close();
  });
  afterEach(() => removeTree(brewery.path));

  /** Where the clone's own origin/main still is: behind the remote, which is at NOW. */
  const BEHIND = '9'.repeat(40);
  /**
   * A git of a clone that is behind its remote: the clone's origin/main is at BEHIND until a fetch
   * runs in the clone itself, while the remote, and a fetch into a git directory of the call's own,
   * answer NOW. It runs nothing, and no gh call has an answer.
   */
  const behindClone = (): ExecProcess => {
    let fetched = false;
    return async (file, args) => {
      if (file !== 'git') return { exitCode: 1, stdout: '', stderr: 'no answer', output: '' };
      if (args.includes('fetch') && !args.some((arg) => arg.startsWith('--git-dir='))) {
        fetched = true;
      }
      const tracked = !fetched && args.some((arg) => arg.includes('origin/main'));
      const stdout = args.includes('--git-common-dir')
        ? `${join(clone, '.git')}\nsha1\n`
        : args.includes('ls-remote')
          ? `${NOW}\trefs/heads/main\n`
          : args.includes('rev-parse')
            ? `${tracked ? BEHIND : NOW}\n`
            : '';
      return { exitCode: 0, stdout, stderr: '', output: stdout };
    };
  };

  it('records the commit git says the base is at', async () => {
    const { exitCode, stderr } = await cliFromCheckout(
      ['recipe', '7', 'nip', 'a small fix'],
      brewery.path,
      {
        exec: cannedGhLogin(behindClone()),
        resolve: (name) => (name === 'gh' ? MADE_UP_GH : `/made-up/bin/${name}`),
        denylist: noDenylist,
        user: () => 'ann',
        env: {},
      },
    );
    assert.equal(exitCode, 0, stderr);
    const reader = openSqliteEventStore(store, { readOnly: true });
    try {
      const state = createCommandLog({ store: reader, recipes }).state();
      assert.equal(state.batches.get('7-1')?.recipe?.name, 'nip');
      assert.equal(askedOf(state, '7-1', webOnly).commit, NOW);
    } finally {
      reader.close();
    }
  });
});

describe('foedrum brew: the base commit its route records', () => {
  const f = brewFixture();

  it('is the one the remote has for the base as it routes', async () => {
    await runBrew(f.setup, f.shell(behave.succeed(), { push: pushAtNow }), request);
    const state = f.log().state();
    assert.equal(state.batches.get('12-1')?.recipe?.name, 'stout');
    assert.equal(askedOf(state, '12-1', f.setup.repositories).commit, NOW);
  });

  it('chooses no recipe when the base cannot be read, and says why', async () => {
    const push = () =>
      fakeBranchPush({
        baseTip: async () => {
          throw new Error('GitHub cannot be reached');
        },
      });
    const code = await runBrew(f.setup, f.shell(behave.succeed(), { push }), request);
    assert.notEqual(code, 0);
    assert.match(f.lines.join('\n'), /GitHub cannot be reached/);
    const batch = f.log().state().batches.get('12-1');
    assert.equal(batch?.lane.kind, 'ordered');
    assert.equal(batch.recipe, undefined);
  });
});

describe('openDriver: where an attempt of a batch with a recorded base commit starts', () => {
  const HEAD = '4'.repeat(40);
  const STOCK = '5'.repeat(40);
  /** The base's tip as the clone last fetched it, and as the remote has it. */
  const STALE = '6'.repeat(40);
  const MOVED = '7'.repeat(40);
  let close: () => void = () => {};
  afterEach(() => close());

  const driven = async (manager: FakeWorktrees, merge?: BaseMerge) => {
    const worktrees: DriverOptions['worktrees'] = [
      { repo: APP, base: 'origin/main', manager, ...(merge === undefined ? {} : { merge }) },
    ];
    const run = await handDrivenRun({
      t0: now,
      recipes,
      driver: { worktrees, reads: () => true },
    });
    close = run.close;
    return run;
  };
  /** The calls of `manager` that make a worktree. */
  const made = (manager: FakeWorktrees) =>
    manager.calls.filter(({ kind }) => kind === 'create' || kind === 'fromCommit');
  const at = (ref: AttemptRef, sha: string) => ({ kind: 'fromCommit', ref, sha });
  /** The manager's own commit, FAKE_COMMIT, stands for the base as it moved since. */
  const manager = (): FakeWorktrees => fakeWorktrees({ root: 'app' });

  it('starts the first attempt at that commit, though the base moved since', async () => {
    const app = manager();
    const run = await driven(app);
    run.accept(ordered);
    run.accept(routed('half', FIRST));
    await run.tick();
    assert.notEqual(FIRST, FAKE_COMMIT);
    assert.deepStrictEqual(made(app), [at(plan, FIRST)]);
  });

  it('starts the retry of the first step at that commit', async () => {
    const app = manager();
    const run = await driven(app);
    run.accept(ordered);
    run.accept(routed('half', FIRST));
    await run.tick();
    run.endSome(
      () => true,
      () => ({ kind: 'failed', retryable: true, reason: 'claude crashed' }),
    );
    await run.tick();
    await run.tick();
    assert.deepStrictEqual(made(app), [at(plan, FIRST), at({ ...plan, attempt: 2 }, FIRST)]);
  });

  it('fetches before it makes the worktree at that commit', async () => {
    const app = manager();
    const order: string[] = [];
    const { fromCommit } = app;
    app.fetch = async () => {
      order.push('fetch');
    };
    app.fromCommit = async (ref, sha) => {
      order.push('fromCommit');
      return fromCommit?.(ref, sha) ?? { kind: 'gone' };
    };
    const run = await driven(app);
    run.accept(ordered);
    run.accept(routed('half', FIRST));
    await run.tick();
    assert.deepStrictEqual(order, ['fetch', 'fromCommit']);
  });

  it('fails the attempt for good, naming the commit, when no clone or remote has it', async () => {
    const app = manager();
    app.fromCommit = async () => ({ kind: 'gone' });
    const run = await driven(app);
    run.accept(ordered);
    run.accept(routed('half', FIRST));
    await run.tick();
    const found = run.log.state().batches.get('b1')?.steps.get('plan')?.attempts.get(1);
    assert.equal(found?.phase, 'finished');
    assert.equal(found.outcome.kind, 'failed');
    assert.equal(found.outcome.retryable, false);
    assert.match(found.outcome.reason, new RegExp(FIRST));
    assert.deepStrictEqual(made(app), []);
  });

  it('merges the base as the remote has it, not as the clone last fetched it', async () => {
    // Every worktree is at FIRST, however it was made.
    const app = fakeWorktrees({ root: 'app', commit: FIRST, baseTip: () => STALE });
    const fake = fakeWorktreeMerge();
    const merge: BaseMerge = {
      base: 'main',
      push: { baseTip: async () => MOVED, isAncestor: async (commit, of) => commit === of },
      worktree: {
        ...fake,
        head: async (path) => {
          const head = await fake.head(path);
          return head === FAKE_COMMIT ? FIRST : head;
        },
      },
    };
    const run = await driven(app, merge);
    run.accept(ordered);
    run.accept(routed('merged', FIRST));
    await run.tick();
    const result = run.log.state().effects.get(effectKey.encode(baseMergeKey(implement)));
    assert.equal((result as { base?: string } | undefined)?.base, MOVED);
  });

  it('starts a claimed pull request at its approved head, not at the base: regression test', async () => {
    const app = manager();
    const run = await driven(app);
    const claimedPullRequest = { head: HEAD, base: 'main', author: 'ada' };
    run.accept({ ...ordered, claimedPullRequest });
    run.accept(routed('half', FIRST));
    await run.tick();
    assert.deepStrictEqual(made(app), [at(plan, HEAD)]);
  });

  it('starts a stocktake at the commit it recorded, not at the base: regression test', async () => {
    const app = manager();
    const run = await driven(app);
    run.accept(ordered);
    run.accept(routed('half', FIRST));
    const result = {
      repo: APP,
      commit: STOCK,
      steps: [{ step: 'plan', lens: 'diff/malt' }],
      earlier: null,
    };
    const key = effectKey.encode(recordedKey('b1', 'half'));
    run.accept({ kind: 'record', event: eventBuilders['effect.applied']({ key, result }) });
    await run.tick();
    assert.deepStrictEqual(made(app), [at(plan, STOCK)]);
  });
});
