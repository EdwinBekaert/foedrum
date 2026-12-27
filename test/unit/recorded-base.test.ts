// The commit of the base a batch of one repository records as its recipe is chosen: what keeps it,
// what records it anew, and the first attempt that starts at it. The real state machine, intake and
// driver over an in-memory store; the tracker, the worktree manager and the merge are fakes.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import { type BaseMerge, baseMergeKey } from '../../src/engine/base-merge.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Command, Ending } from '../../src/engine/decide.ts';
import type { DriverOptions } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { createIntake, type TargetTracker } from '../../src/engine/intake.ts';
import type { TargetIssue } from '../../src/engine/issue-claims.ts';
import { askedOf } from '../../src/engine/shelf.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { recordedKey } from '../../src/engine/stocktake-record.ts';
import type { Event } from '../../src/schemas/events.ts';
import { blockersNotRead } from '../helpers/blockers.ts';
import { eventBuilders } from '../helpers/events.ts';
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
  /** One pass that reads the Brewery issue `number`, labelled with the recipe half. */
  const poll = async (number: number): Promise<void> => {
    const issue: TargetIssue = {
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
    };
    const tracker: TargetTracker = {
      issues: async (repo) => (repo === brewery ? [issue] : []),
      pullRequest: async () => 'open',
      labelsAdded: addedByAuthor((repo) => (repo === brewery ? [issue] : [])),
      blockers: blockersNotRead,
    };
    const tips = new Map([
      [APP, FIRST],
      [SITE, LATER],
    ]);
    await createIntake({
      log,
      brewery,
      tracker,
      claims: fakeGitHub().host,
      claimant: { brewery, login: 'alice' },
      authors: ['alice'],
      repositories: repositories.map(({ repo }) => ({
        repo,
        alias: repo.slice('acme/'.length),
        filter: { labels: ['foedrum'] },
      })),
      breweryRepositories: repositories,
      capacity: 5,
      clock: () => now,
      baseOf: async (repo) => tips.get(repo) ?? assert.fail(`no repository ${repo}`),
    }).poll();
  };

  it("routes an order with the base commit of the order's own repository", async () => {
    accept({ kind: 'order', batchId: 'site-7', order: { issue: 7, repo: SITE } });
    const key = effectKey.encode({ batchId: 'site-7', effect: 'order.issue' });
    accept({ kind: 'record', event: eventBuilders['effect.applied']({ key, result: 12 }) });
    await poll(12);
    assert.equal(log.state().batches.get('site-7')?.recipe?.name, 'half');
    assert.equal(askedOf(log.state(), 'site-7', repositories).commit, LATER);
  });

  it('records no base commit for an order with no single repository: regression test', async () => {
    accept({ kind: 'order', batchId: '12-1', order: { issue: 12 } });
    await poll(12);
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
