// The commands that change state, and `stuck`, through runCli with an in-memory event store: each
// parses its untrusted input with its schema, appends through the command log with who issued it
// and from where, and refuses what decide refuses.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { rewindNoteOf } from '../../src/brewers/attempt-notes.ts';
import type { BrewerSource } from '../../src/cli/brewer-report.ts';
import { commands } from '../../src/cli/commands.ts';
import type { LensSource } from '../../src/cli/lens-report.ts';
import { type CliContext, type CliResult, runCli } from '../../src/cli/run.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold, InvalidLogError } from '../../src/engine/fold.ts';
import { invalidRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Question, StepOutcome } from '../../src/schemas/step-outcome.ts';
import { append, BARKEEPER, grantsOf, REASON } from '../helpers/barkeeper.ts';
import {
  BREWERY,
  githubWith,
  issueDesk,
  issuesConfig,
  LOGIN,
  sendBackRecipes,
} from '../helpers/barkeeper-issues.ts';
import { blockerIssue, githubReadsOf } from '../helpers/blocked-approval.ts';
import { blockersNotRead } from '../helpers/blockers.ts';
import { breweryConfig, repositoryConfig } from '../helpers/brewery-config.ts';
import { checkRecipes, stepBatch } from '../helpers/check-batches.ts';
import { linux } from '../helpers/doctor-facts.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { type FakeGitHub, fakeGitHub } from '../helpers/fake-github.ts';
import {
  type FakeGitHubApi,
  type FakeGitHubApiOptions,
  fakeGitHubApi,
} from '../helpers/fake-github-api.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { findingsEnding } from '../helpers/findings-stop.ts';
import { firstHead, fixPullRequest, openedOnTap } from '../helpers/open-pull-request.ts';
import { reviewProblem } from '../helpers/review-verdict.ts';
import { config as foedrumJsonc } from '../helpers/serve-brewery.ts';
import { blockOf, partsOf } from '../helpers/stuck-reasons.ts';
import { windDownStarted } from '../helpers/wind-down.ts';

const cwd = join(sep, 'work', 'brewery');
const storePath = join(cwd, '.foedrum', 'index.db');
const t0 = new Date('2026-10-15T12:00:00.000Z');
const iso = (minutes: number): string => new Date(t0.getTime() + minutes * 60_000).toISOString();
const SHA = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const recipes = fakeRecipes({
  pint: fakeRecipe({ steps: ['plan', 'implement'], maxAttempts: 1 }),
  stout: fakeRecipe({ steps: ['analyze', 'plan', 'implement'] }),
  // One plan step and no pull request: its plan waits for review.
  mash: fakeRecipe({ steps: ['plan'], pullRequests: [] }),
});
const questions: Question[] = [
  {
    q: 'Which database should the cache use?',
    options: ['sqlite', 'redis'],
    recommended: 'sqlite',
    whyBlocking: 'The two need different migrations',
  },
  {
    q: 'Keep the old endpoint?',
    options: ['yes', 'no'],
    recommended: 'yes',
    whyBlocking: 'Clients may still call it',
  },
];

describe('foedrum: commands that change state', () => {
  let store: EventStore;
  let opened: { readOnly: string[]; writable: string[] };

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    opened = { readOnly: [], writable: [] };
    const log = createCommandLog({ store, recipes });
    const issue = (command: Parameters<typeof log.issue>[0]) =>
      assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
    // 21-1 asks two questions at plan; 22-1, 24-1, 25-1 and 26-1 used up their attempts at plan;
    // 23-1 brews.
    // The Cellar drives 22-1.
    store.withTransaction((tx) =>
      tx.putBatchLease({ batchId: '22-1', owner: 'cellar', expiresAt: new Date(iso(3)) }),
    );
    for (const issueNumber of [21, 22, 23, 24, 25, 26]) {
      const batchId = `${issueNumber}-1`;
      issue({ kind: 'order', batchId, order: { issue: issueNumber } });
      issue({ kind: 'route', batchId, recipe: 'pint', reason: 'label', source: 'label' });
      issue({
        kind: 'record',
        event: eventBuilders['step.started']({ batchId, stepId: 'plan' }),
      });
    }
    const plan1 = { stepId: 'plan', attempt: 1 } as const;
    issue({
      kind: 'finish',
      batchId: '21-1',
      ...plan1,
      ending: { kind: 'needs_input', questions },
    });
    const failed = { kind: 'failed', retryable: true, reason: 'tests fail' } as const;
    for (const batchId of ['22-1', '24-1', '25-1', '26-1']) {
      issue({ kind: 'finish', batchId, ...plan1, ending: failed });
    }
  });
  afterEach(() => store.close());

  // Closing is counted, not done, so the test can read the store afterwards.
  // A serve drives this Brewery, so no line above the batches says that none does.
  const kept = (): EventStore => ({ ...store, serveSeen: () => t0, close: () => {} });
  const context = (overrides: Partial<CliContext> = {}): CliContext => ({
    cwd,
    gatherDoctorFacts: async () => linux(),
    openStore: (path) => {
      opened.readOnly.push(path);
      return kept();
    },
    openWritableStore: (path) => {
      opened.writable.push(path);
      return kept();
    },
    recipes: () => recipes,
    brewers: () => ({
      brewers: [{ name: 'planner', path: 'brewers/planner.md' }],
      step: () => undefined,
    }),
    lenses: () => ({
      lenses: [{ name: 'diff/correctness', path: 'defaults/lenses/diff/correctness.md' }],
      step: () => undefined,
    }),
    user: () => 'ada',
    surface: 'terminal',
    now: () => t0,
    // 14:00 there at t0.
    zone: () => 'Europe/Brussels',
    readKeptBranches: async () => assert.fail('no kept branch to read'),
    // Git is not asked: the commits are taken as they were typed, which tests of a full sha rely on.
    resolveRewindCommits: async (commits) => ({
      commits: commits.map(([repo, sha]) => [repo, sha]),
    }),
    config: () => assert.fail('no foedrum.jsonc to read'),
    claims: () => assert.fail('no claim host to reach'),
    queue: () => assert.fail('no queue to read'),
    serve: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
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
  const run = (argv: string[], overrides: Partial<CliContext> = {}): Promise<CliResult> =>
    runCli(argv, context(overrides));
  const appended = (count: number): Event[] =>
    store
      .eventsAfter(0)
      .slice(-count)
      .map(({ event }) => event);
  const lastId = () => store.lastEventId();
  const ok = (stdout: string): CliResult => ({ exitCode: 0, stdout, stderr: '' });
  const refused = (command: string, reason: string): CliResult => ({
    exitCode: 1,
    stdout: '',
    stderr: `foedrum ${command}: ${reason}\n`,
  });

  const plan = {
    status: 'done',
    summary: 'Planned',
    assumptions: [],
    subOrders: [
      {
        id: 'one',
        title: 'One',
        repo: 'acme/api',
        size: { lines: 10, mechanism: 'a flag' },
        doneWhen: ['a test passes'],
        touches: [{ path: 'src' }],
        recipe: 'pint',
        why: 'small',
        ready: true,
      },
    ],
  };
  const digest = createHash('sha256').update(JSON.stringify(plan)).digest('hex').slice(0, 16);
  /** Batch 27-1 of mash, its plan #1 waiting Stuck for its review. */
  const waiting = (): void => {
    const log = createCommandLog({ store, recipes });
    const issue = (command: Parameters<typeof log.issue>[0]) =>
      assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
    const batchId = '27-1';
    issue({ kind: 'order', batchId, order: { issue: 27 } });
    issue({ kind: 'route', batchId, recipe: 'mash', reason: 'label', source: 'label' });
    issue({ kind: 'record', event: eventBuilders['step.started']({ batchId, stepId: 'plan' }) });
    issue({
      kind: 'finish',
      batchId,
      stepId: 'plan',
      attempt: 1,
      ending: { kind: 'succeeded', output: plan },
    });
    assert.equal(log.state().batches.get(batchId)?.lane.kind, 'stuck');
  };

  describe('handover (ADR 0340)', () => {
    const finishWith = (handover: string[]) => {
      const log = createCommandLog({ store, recipes });
      const ending = { kind: 'failed', retryable: true, reason: 'it failed' } as const;
      const at = { batchId: '23-1', stepId: 'plan', attempt: 1 };
      assert.equal(log.issue({ kind: 'finish', ...at, ending, handover }, t0).kind, 'accepted');
    };

    it("lists a batch's lines by step and attempt, as a model's text", async () => {
      finishWith(['Only a handover says this', 'And this']);
      const result = await run(['handover', '23']);
      assert.equal(result.exitCode, 0);
      assert.match(result.stdout, /^23-1: 2 handover lines a model wrote, to read as data\.$/m);
      assert.match(result.stdout, /^plan#1\.1: Only a handover says this$/m);
      assert.match(result.stdout, /^plan#1\.2: And this$/m);
    });

    it('escapes a control character in a line', async () => {
      finishWith(['before\u001b[2Jafter\u009bend']);
      const { stdout } = await run(['handover', '23']);
      assert.ok(stdout.includes('before\\u001b[2Jafter\\u009bend'), stdout);
      for (const code of [0x1b, 0x9b]) {
        assert.ok(!stdout.includes(String.fromCodePoint(code)), stdout);
      }
    });

    it('says a batch has none', async () => {
      const result = await run(['handover', '23']);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, '23-1: no handover lines\n');
    });

    it('refuses a batch that is not there, naming it', async () => {
      const result = await run(['handover', '99']);
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /#99/);
    });

    it('opens only the read-only store, and appends nothing', async () => {
      finishWith(['A line']);
      const before = lastId();
      opened.writable.length = 0;
      assert.equal((await run(['handover', '23'])).exitCode, 0);
      assert.deepStrictEqual(opened.writable, []);
      assert.equal(lastId(), before);
    });
  });

  it('opens only the read-only store for a read-only command, and appends nothing', async () => {
    const before = lastId();
    for (const argv of [
      ['status'],
      ['stuck'],
      ['replay', '21'],
      ['doctor'],
      ['brewers'],
      ['lenses'],
    ]) {
      assert.equal((await run(argv)).exitCode, 0, argv.join(' '));
    }
    assert.deepStrictEqual(opened.writable, []);
    assert.equal(lastId(), before);
  });

  it("never loads the Brewery's recipes for a read-only command (ADR 0053)", async () => {
    const recipes = () => {
      throw new Error('the recipes were loaded');
    };
    // status loads them while a limit can hold: see "status: the limits that hold".
    for (const argv of [['stuck'], ['replay', '21'], ['doctor'], ['brewers'], ['lenses']]) {
      assert.equal((await run(argv, { recipes })).exitCode, 0, argv.join(' '));
    }
  });

  it("refuses a command that needs recipes with doctor's line when they do not load, and appends nothing", async () => {
    const line = invalidRecipes(['recipes/pint.jsonc: EACCES']);
    const before = lastId();
    const recipes = () => {
      throw new Error(line);
    };
    assert.deepStrictEqual(await run(['retry', '22'], { recipes }), refused('retry', line));
    assert.equal(lastId(), before);
  });

  it('opens the writable store in .foedrum of the working directory for each one that does', async () => {
    waiting();
    // One accepted command line per command the registry says changes state.
    const lines: Record<string, string[]> = {
      retry: ['retry', '22'],
      skip: ['skip', '24'],
      answer: ['answer', '21', 'sqlite', 'yes'],
      // 27-1's plan waits for its review.
      approve: ['approve', '27'],
      recipe: ['recipe', '25', 'stout', 'start over'],
      rewind: ['rewind', '26', 'plan', `acme/app=${SHA}`],
      cancel: ['cancel', '23'],
      // Sub-order #91 of order #90, never brewed, merged by hand.
      merged: ['merged', '91', 'https://github.com/acme/app/pull/5'],
      // Sub-order #92 of order #90, never brewed, left out.
      drop: ['drop', '92', 'not worth building'],
      pause: ['pause', '21'],
      continue: ['continue', '21'],
      // 22-1 brews again after the retry above; cancel ended 23-1.
      stop: ['stop', '22'],
      'wind-down': ['wind-down'],
      // The Barkeeper's alone records its change; a person's opens no store.
      concurrency: ['concurrency', '3', '--reason', REASON],
      order: ['order', '#99'],
      pr: ['pr', 'web#7'],
      rank: ['rank', '#98', 'first'],
      takeover: ['takeover', '22', '--as', 'ann'],
      grant: ['grant', 'retry'],
      // Takes back the right the grant above handed over.
      revoke: ['revoke', 'retry'],
      group: ['group', 'One ticket', '31', '32'],
      file: ['file', 'A title', 'Where and why.'],
      label: ['label', '33', 'bug'],
      close: ['close', '34'],
      // 93-1 is on tap with its pull request acme/api#12.
      'send-back': ['send-back', 'api#12', 'Name the flag.'],
      // A review of 93-1's pull request recorded problem 1.
      point: ['point', 'api#12', '1', '--fix'],
      fix: ['fix', 'api#13', 'scrivener-docs', 'Correct one sentence.'],
      // 94-1 is on tap with its pull request acme/api#13.
      ready: ['ready', 'api#13', '--head', firstHead, '--reviewed', 'all of it'],
      review: ['review', 'api#13'],
      'merge-after': ['merge-after', 'api#13', 'api#12'],
      // The Barkeeper's alone.
      note: ['note', 'ask about the cache'],
      todo: ['todo', 'add', 'log the agent in'],
    };
    // group, file, label and close write the issues of a fake GitHub; send-back reads the alias of
    // its repository and needs the recipe that takes a note back.
    const github = githubWith(BREWERY, [31, 32, 33, 34]);
    const onIssues: Partial<CliContext> = {
      config: () => issuesConfig,
      claims: () => github.host,
      issueMarks: () => issueDesk(github),
    };
    const sentBack: Partial<CliContext> = {
      recipes: () => sendBackRecipes(),
      config: () => issuesConfig,
    };
    // rank reads the intake's queue: one labelled Brewery issue, #98.
    const queued: Partial<CliContext> = {
      config: () =>
        BreweryConfig.parse(
          breweryConfig({ brewery: 'acme/brewery', users: ['ada'], repositories: {} }),
        ),
      queue: () => ({
        tracker: {
          issues: async () => [
            {
              number: 98,
              state: 'open',
              pullRequest: false,
              labels: ['recipe:pint'],
              milestone: undefined,
              assignees: [],
              author: 'ada',
              created: iso(-60),
              blockedBy: 0,
            },
          ],
          pullRequest: async () => 'open',
          labelsAdded: async () => [],
          blockers: blockersNotRead,
        },
        login: async () => 'ada',
      }),
    };
    // merged reads the pull request's state through the same tracker.
    const merged: Partial<CliContext> = {
      config: () =>
        BreweryConfig.parse(
          breweryConfig({ brewery: 'acme/brewery', users: ['ada'], repositories: {} }),
        ),
      queue: () => ({
        tracker: {
          issues: async () => [],
          pullRequest: async () => 'merged',
          labelsAdded: async () => [],
          blockers: blockersNotRead,
        },
        login: async () => 'ada',
      }),
    };
    // pr claims an open pull request of acme/web on the fake claim host, which it reads through the
    // pull request reads, and orders it with the guest-tasting recipe, which the Brewery must have.
    const claimed: Partial<CliContext> = {
      recipes: () => fakeRecipes({ 'guest-tasting': fakeRecipe({ steps: ['plan'] }) }),
      config: () =>
        BreweryConfig.parse(
          breweryConfig({
            brewery: 'acme/brewery',
            users: ['ada'],
            repositories: {
              'acme/web': repositoryConfig({ alias: 'web', intake: { labels: ['foedrum'] } }),
            },
          }),
        ),
      claims: () => fakeGitHub().host,
      pullRequests: () => ({
        read: async () => ({
          state: 'open',
          head: SHA,
          base: 'main',
          author: 'bob',
          branch: 'feature/greet',
        }),
      }),
    };
    // What a command reaches beyond the store; the others need none of it.
    const overridesOf: Record<string, Partial<CliContext>> = {
      rank: queued,
      merged,
      pr: claimed,
      group: onIssues,
      file: onIssues,
      label: onIssues,
      close: onIssues,
      'send-back': sentBack,
      point: { config: () => issuesConfig },
      fix: { config: () => issuesConfig },
      ready: { config: () => issuesConfig },
      review: { config: () => issuesConfig },
      // merge-after reads the pull request it is to wait for, which is open.
      'merge-after': {
        config: () => issuesConfig,
        claims: () => github.host,
        queue: queued.queue ?? assert.fail('no queue'),
        pullRequests: () => ({
          read: async () => ({
            state: 'open',
            head: SHA,
            base: 'main',
            author: 'bob',
            branch: 'feature/greet',
          }),
        }),
      },
      note: { surface: BARKEEPER },
    };
    store.withTransaction((tx) => {
      tx.append(
        eventBuilders['batch.ordered']({ batchId: '90-1', order: { issue: 90 }, routeBy: iso(60) }),
      );
      tx.append(
        eventBuilders['order.decomposed']({
          batchId: '90-1',
          subOrders: [
            { issue: 91, repo: 'acme/app' },
            { issue: 92, repo: 'acme/app' },
          ],
          dependencies: [],
        }),
      );
      for (const event of openedOnTap('93-1')) tx.append(event);
      const another = 'https://github.com/acme/api/pull/13';
      for (const event of openedOnTap('94-1', 'ale', firstHead, another)) tx.append(event);
      const reviewed = { batchId: '93-1', pullRequest: fixPullRequest, head: firstHead };
      tx.append(eventBuilders['pull_request.review_asked'](reviewed));
      tx.append(eventBuilders['pull_request.review_started']({ batchId: '93-1' }));
      tx.append(
        eventBuilders['pull_request.review_ended']({
          batchId: '93-1',
          end: {
            kind: 'done',
            changed: ['src/price.js'],
            read: [],
            items: [],
            files: [],
            runs: [],
            problems: [reviewProblem()],
            notDone: [],
            rules: [],
          },
        }),
      );
    });
    // concurrency is the Barkeeper's here, with the right it needs and a foedrum.jsonc in memory.
    append(store, grantsOf(['settings']));
    const barkeeper: Partial<CliContext> = {
      surface: BARKEEPER,
      configFile: { read: () => foedrumJsonc(), write: () => {} },
    };
    // brew is a driver: it opens the store through serve's wiring, as serve does, and so is mash,
    // which brews to its question, and lauter, which brews its session; so is resume on a running
    // batch, and on a finished attempt it appends nothing.
    // not-now and talk read GitHub and, for talk, a discussion's environment: their own tests
    // run them on a real store. ticket and milestone read GitHub too, and are run the same way.
    // helper starts claude, and its own tests run it.
    const elsewhere = [
      'helper',
      'brew',
      'mash',
      'lauter',
      'resume',
      'not-now',
      'talk',
      'ticket',
      'milestone',
    ];
    const names = commands
      .filter((command) => command.changesState && !elsewhere.includes(command.name))
      .map(({ name }) => name);
    assert.deepStrictEqual(names.toSorted(), Object.keys(lines).toSorted());
    for (const name of names) {
      opened = { readOnly: [], writable: [] };
      const overrides = name === 'concurrency' ? barkeeper : overridesOf[name];
      assert.equal((await run(lines[name] ?? [], overrides)).exitCode, 0, name);
      assert.deepStrictEqual(opened, { readOnly: [], writable: [storePath] }, name);
    }
  });

  it('opens no event store for a person’s concurrency', async () => {
    const writes: string[] = [];
    const configFile = {
      read: () => foedrumJsonc(),
      write: (text: string) => void writes.push(text),
    };
    assert.equal((await run(['concurrency', '3'], { configFile })).exitCode, 0);
    assert.equal(writes.length, 1);
    assert.deepStrictEqual(opened, { readOnly: [], writable: [] });
  });

  it('fails without creating a store where there is none', async () => {
    assert.deepStrictEqual(
      await run(['cancel', '21'], { openWritableStore: () => undefined }),
      refused('cancel', `no event store at ${storePath}`),
    );
  });

  it('closes the store it opened', async () => {
    let closed = 0;
    await run(['cancel', '23'], {
      openWritableStore: () => ({
        ...store,
        close: () => {
          closed++;
        },
      }),
    });
    assert.equal(closed, 1);
  });

  it('closes the store it opened on every refusal too', async () => {
    // An attempt that starts without being scheduled: the fold refuses the log.
    const broken = openSqliteEventStore(':memory:');
    broken.withTransaction((tx) => {
      tx.append(
        eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 }, routeBy: iso(60) }),
      );
      tx.append(eventBuilders['step.started']({ batchId: '11-1', stepId: 'plan' }));
    });
    const cases: [string[], EventStore, number][] = [
      [['retry', '23'], store, 1],
      [['answer', '21', 'sqlite'], store, 1],
      [['cancel', '11'], broken, 1],
    ];
    try {
      for (const [argv, target, exitCode] of cases) {
        let closed = 0;
        const result = await run(argv, {
          openWritableStore: () => ({
            ...target,
            close: () => {
              closed++;
            },
          }),
        });
        assert.equal(result.exitCode, exitCode, argv.join(' '));
        assert.equal(closed, 1, argv.join(' '));
      }
    } finally {
      broken.close();
    }
  });

  describe('retry', () => {
    it('takes what its refusal says still works, a cancel and another recipe (regression test)', async () => {
      const broken = fakeRecipes({
        pint: {
          ...fakeRecipe({ steps: ['plan', 'implement'], maxAttempts: 1 }),
          deadlineMs: () => {
            throw new Error('the recipe could not be read');
          },
        },
        stout: fakeRecipe({ steps: ['analyze'] }),
      });
      const choose = await run(['recipe', '22', 'stout', 'its recipe broke'], {
        recipes: () => broken,
      });
      assert.equal(choose.exitCode, 0, choose.stderr);
      const cancel = await run(['cancel', '24'], { recipes: () => broken });
      assert.equal(cancel.exitCode, 0, cancel.stderr);
    });

    it('tells an invalid log as what it is, with no advice about the batch', async () => {
      const broken = fakeRecipes({
        pint: {
          ...fakeRecipe({ steps: ['plan', 'implement'], maxAttempts: 1 }),
          deadlineMs: () => {
            throw new InvalidLogError(3, 'batch.stuck', 'the log broke');
          },
        },
      });
      const result = await run(['retry', '22'], { recipes: () => broken });
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /Invalid event log at event 3/);
      assert.doesNotMatch(result.stderr, /could not|cancel it/);
    });

    it('keeps what the recipe threw on one line', async () => {
      const broken = fakeRecipes({
        pint: {
          ...fakeRecipe({ steps: ['plan', 'implement'], maxAttempts: 1 }),
          deadlineMs: () => {
            throw new Error('first line\nsecond line');
          },
        },
      });
      assert.deepStrictEqual(
        await run(['retry', '22'], { recipes: () => broken }),
        refused(
          'retry',
          'batch 22-1 could not be changed: first line; if its recipe is what failed, cancel it or choose another recipe',
        ),
      );
    });

    it('says which batch could not be read, in one line, when its recipe throws', async () => {
      const throwing = fakeRecipe({ steps: ['plan', 'implement'], maxAttempts: 1 });
      const broken = fakeRecipes({
        pint: {
          ...throwing,
          deadlineMs: () => {
            throw new Error('recipe pint has no step plan');
          },
        },
      });
      assert.deepStrictEqual(
        await run(['retry', '22'], { recipes: () => broken }),
        refused(
          'retry',
          'batch 22-1 could not be changed: recipe pint has no step plan; if its recipe is what failed, cancel it or choose another recipe',
        ),
      );
    });

    it('schedules another attempt, recorded with who issued it and from where', async () => {
      assert.deepStrictEqual(await run(['retry', '22']), ok('#22 brewing: plan #2 scheduled\n'));
      assert.deepStrictEqual(appended(2), [
        eventBuilders['batch.resumed']({
          batchId: '22-1',
          by: 'ada',
          via: 'terminal',
          action: 'retry',
        }),
        eventBuilders['step.scheduled']({
          batchId: '22-1',
          stepId: 'plan',
          attempt: 2,
          deadlineAt: iso(60),
          retry: true,
        }),
      ]);
    });

    it('records the surface and the user it is given', async () => {
      await run(['retry', '22'], { user: () => 'grace', surface: 'plugin' });
      assert.deepStrictEqual(
        appended(2)[0],
        eventBuilders['batch.resumed']({
          batchId: '22-1',
          by: 'grace',
          via: 'plugin',
          action: 'retry',
        }),
      );
    });

    it('refuses what decide refuses, appending nothing', async () => {
      const before = lastId();
      assert.deepStrictEqual(
        await run(['retry', '23']),
        refused('retry', 'batch 23-1 is brewing; retry needs it stuck'),
      );
      assert.deepStrictEqual(await run(['retry', '99']), refused('retry', '#99 has no batch'));
      assert.equal(lastId(), before);
    });
  });

  describe('skip', () => {
    it('goes on after the step the batch stopped at', async () => {
      assert.deepStrictEqual(
        await run(['skip', '22']),
        ok('#22 brewing: implement #1 scheduled\n'),
      );
      assert.equal(appended(2)[0]?.type, 'batch.resumed');
    });
  });

  describe('cancel', () => {
    it('cancels a batch in any lane but the terminal ones', async () => {
      assert.deepStrictEqual(await run(['cancel', '23']), ok('#23 cancelled\n'));
      assert.deepStrictEqual(appended(1), [
        eventBuilders['batch.cancelled']({
          at: '2026-10-15T12:00:00.000Z',
          batchId: '23-1',
          by: 'ada',
          via: 'terminal',
        }),
      ]);
      assert.deepStrictEqual(
        await run(['cancel', '23']),
        refused(
          'cancel',
          'batch 23-1 is cancelled; cancel needs it ordered, brewing, conditioning or stuck',
        ),
      );
    });
  });

  describe('approve (ADR 0281, #588)', () => {
    it('signs off the plan, recorded with who, from where and its digest, and the batch goes on tap', async () => {
      waiting();
      assert.deepStrictEqual(
        await run(['approve', '27'], { user: () => 'grace', surface: 'plugin' }),
        ok('#27 on tap: plan approved\n'),
      );
      assert.deepStrictEqual(appended(2), [
        eventBuilders['batch.approved']({
          batchId: '27-1',
          stepId: 'plan',
          attempt: 1,
          plan: digest,
          by: 'grace',
          via: 'plugin',
          at: t0.toISOString(),
        }),
        eventBuilders['batch.on_tap']({ batchId: '27-1', pullRequests: [] }),
      ]);
    });

    it('appends the approval and on tap in one transaction', async () => {
      waiting();
      const transactions: string[][] = [];
      const counted = (): EventStore => ({
        ...kept(),
        withTransaction: (use) =>
          store.withTransaction((tx) => {
            const types: string[] = [];
            transactions.push(types);
            return use({
              ...tx,
              append: (event) => {
                types.push(event.type);
                return tx.append(event);
              },
            });
          }),
      });
      assert.equal((await run(['approve', '27'], { openWritableStore: counted })).exitCode, 0);
      assert.deepStrictEqual(
        transactions.filter((types) => types.length > 0),
        [['batch.approved', 'batch.on_tap']],
      );
    });

    it('refuses a batch that waits for no plan review, naming its lane, and appends nothing', async () => {
      const before = lastId();
      assert.deepStrictEqual(
        await run(['approve', '23']),
        refused('approve', 'batch 23-1 is brewing; approve needs it stuck'),
      );
      assert.deepStrictEqual(
        await run(['approve', '22']),
        refused('approve', 'batch 22-1 is stuck on attempts exhausted, not on a plan to review'),
      );
      assert.equal(lastId(), before);
    });

    it('is a command of the registry that changes state', () => {
      const approve = commands.find(({ name }) => name === 'approve');
      assert.equal(approve?.changesState, true);
      assert.deepStrictEqual(approve?.positionals, ['issue']);
    });
  });

  describe('approve --blocked-by (#2370)', () => {
    const githubWithBlockers = (instead?: FakeGitHubApiOptions['instead']) =>
      fakeGitHubApi({
        login: LOGIN,
        issues: {
          [BREWERY]: [
            { number: 27, labels: [], author: LOGIN, title: 'Order' },
            { number: 28, labels: [], author: LOGIN, title: 'Milestone' },
            { number: 29, labels: [], author: LOGIN, title: 'Shipped', state: 'closed' },
          ],
          'acme/api': [
            blockerIssue(12),
            blockerIssue(13, { pullRequest: true }),
            blockerIssue(14, { state: 'closed' }),
            blockerIssue(27),
          ],
        },
        ...(instead === undefined ? {} : { instead }),
      });
    let api: FakeGitHubApi;
    beforeEach(() => {
      api = githubWithBlockers();
      waiting();
    });

    /** `foedrum approve 27` with `--blocked-by` each of `blockers`, then `more` arguments. */
    const approveBlocked = (
      blockers: readonly string[],
      more: readonly string[] = [],
      overrides: Partial<CliContext> = {},
    ) =>
      run(['approve', '27', ...blockers.flatMap((each) => ['--blocked-by', each]), ...more], {
        ...githubReadsOf(api),
        ...overrides,
      });
    /** The command is refused, saying each of `saying`, and records nothing. */
    const refusesBlockers = async (
      blockers: readonly string[],
      ...saying: RegExp[]
    ): Promise<string> => {
      const before = lastId();
      const result = await approveBlocked(blockers);
      assert.equal(result.exitCode, 1, `${result.stdout}${result.stderr}`);
      for (const pattern of saying) assert.match(result.stderr, pattern);
      assert.equal(lastId(), before);
      return result.stderr;
    };

    it('records the issues the plan waits for in batch.approved, of the Brewery and of a target repository', async () => {
      const result = await approveBlocked(['#28', 'api#12']);
      assert.equal(result.exitCode, 0, result.stderr);
      const [approved, onTap] = appended(2);
      assert.equal(onTap?.type, 'batch.on_tap');
      assert.equal(approved?.type, 'batch.approved');
      assert.partialDeepStrictEqual(approved, {
        batchId: '27-1',
        blockedBy: [{ issue: 28 }, { repo: 'acme/api', issue: 12 }],
      });
    });

    it("accepts an issue of another repository with the order's own number", async () => {
      const result = await approveBlocked(['api#27']);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.partialDeepStrictEqual(appended(2)[0], {
        blockedBy: [{ repo: 'acme/api', issue: 27 }],
      });
    });

    it('approve --blocked-by refuses a closed issue and records nothing', async () => {
      // The first is open: every issue named is read, not the first alone.
      await refusesBlockers(['api#12', 'api#14'], /api#14/, /closed/);
    });

    it('refuses a closed issue of the Brewery, and records nothing', async () => {
      await refusesBlockers(['#29'], /#29/, /closed/);
    });

    it('refuses an issue that does not exist, and records nothing', async () => {
      await refusesBlockers(['api#999'], /api#999/, /does not exist/);
    });

    it('refuses a pull request, and records nothing', async () => {
      await refusesBlockers(['api#13'], /api#13/, /pull request/);
    });

    it('refuses the order itself, and records nothing', async () => {
      await refusesBlockers(['#27'], /#27/, /itself/);
    });

    it('refuses 21 issues at once by the command’s own bound, records nothing, and takes 20', async () => {
      const numbers = Array.from({ length: 21 }, (_, at) => 101 + at);
      api.issues['acme/api'] = numbers.map((number) => blockerIssue(number));
      const blockers = numbers.map((number) => `api#${number}`);
      const before = lastId();
      const refusal = await approveBlocked(blockers);
      assert.equal(refusal.exitCode, 2, refusal.stderr);
      assert.match(refusal.stderr, /invalid <blocked-by>: .*<=20 items/);
      assert.equal(lastId(), before);
      const result = await approveBlocked(blockers.slice(0, 20));
      assert.equal(result.exitCode, 0, result.stderr);
      const [approved] = appended(2);
      assert.ok(approved?.type === 'batch.approved');
      assert.equal(approved.blockedBy?.length, 20);
    });

    /** Batch web-3 of acme/web#3, under Brewery issue 30, its plan waiting for its review. */
    const waitingClaimed = (): void => {
      const log = createCommandLog({ store, recipes });
      const issue = (command: Parameters<typeof log.issue>[0]) =>
        assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
      const batchId = 'web-3';
      issue({ kind: 'order', batchId, order: { issue: 3, repo: 'acme/web' } });
      issue({ kind: 'route', batchId, recipe: 'mash', reason: 'label', source: 'label' });
      const key = effectKey.encode({ batchId, effect: 'order.issue' });
      issue({ kind: 'record', event: eventBuilders['effect.applied']({ key, result: 30 }) });
      issue({ kind: 'record', event: eventBuilders['step.started']({ batchId, stepId: 'plan' }) });
      const ending = { kind: 'succeeded', output: plan } as const;
      issue({ kind: 'finish', batchId, stepId: 'plan', attempt: 1, ending });
      assert.equal(log.state().batches.get(batchId)?.lane.kind, 'stuck');
      api.issues['acme/web'] = [blockerIssue(3)];
      api.issues[BREWERY]?.push({ number: 30, labels: [], author: LOGIN, title: 'Claimed' });
    };
    for (const [what, blocker] of [
      ['its own target issue', 'web#3'],
      ['its Brewery issue', '#30'],
    ] as const) {
      it(`refuses a claimed order ${what}, and records nothing`, async () => {
        waitingClaimed();
        const before = lastId();
        const result = await run(['approve', '30', '--blocked-by', blocker], githubReadsOf(api));
        assert.equal(result.exitCode, 1, `${result.stdout}${result.stderr}`);
        assert.ok(result.stderr.includes(blocker), result.stderr);
        assert.match(result.stderr, /itself/);
        assert.equal(lastId(), before);
      });
    }

    it('accepts for a claimed order the issues that share only a number with it', async () => {
      waitingClaimed();
      // The order is acme/web#3 under Brewery issue 30: each of these has the other's number.
      api.issues['acme/api']?.push(blockerIssue(30));
      api.issues[BREWERY]?.push({ number: 3, labels: [], author: LOGIN, title: 'Milestone' });
      const blockers = ['--blocked-by', 'api#30', '--blocked-by', '#3'];
      const result = await run(['approve', '30', ...blockers], githubReadsOf(api));
      assert.equal(result.exitCode, 0, result.stderr);
      assert.partialDeepStrictEqual(appended(2)[0], {
        batchId: 'web-3',
        blockedBy: [{ repo: 'acme/api', issue: 30 }, { issue: 3 }],
      });
    });

    it('accepts for a claimed order another issue of its target repository', async () => {
      waitingClaimed();
      api.issues['acme/web']?.push(blockerIssue(4));
      const result = await run(['approve', '30', '--blocked-by', 'web#4'], githubReadsOf(api));
      assert.equal(result.exitCode, 0, result.stderr);
      assert.partialDeepStrictEqual(appended(2)[0], {
        batchId: 'web-3',
        blockedBy: [{ repo: 'acme/web', issue: 4 }],
      });
    });

    it('approve --blocked-by refuses a repository foedrum.jsonc does not name', async () => {
      await refusesBlockers(['zzz#4'], /foedrum\.jsonc/, /zzz/);
    });

    it('refuses a value that names no issue, and records nothing', async () => {
      const before = lastId();
      const result = await approveBlocked(['soon']);
      assert.notEqual(result.exitCode, 0);
      assert.match(result.stderr, /<alias>#<n>/);
      assert.equal(lastId(), before);
    });

    it('records nothing when GitHub cannot be read, and does not say the issue does not exist', async () => {
      api = githubWithBlockers((_method, url) =>
        url.pathname === '/repos/acme/api/issues/12'
          ? { status: 500, body: { message: 'Server Error' } }
          : undefined,
      );
      const said = await refusesBlockers(['api#12'], /api#12/);
      assert.doesNotMatch(said, /does not exist/);
    });

    it('status names the issue an approved plan waits for', async () => {
      const approved = await approveBlocked(['api#12', '#28']);
      assert.equal(approved.exitCode, 0, approved.stderr);
      const { stdout } = await run(['status'], githubReadsOf(api));
      assert.match(stdout, /#27\b.*approved.*waits for .*api#12\b/);
      assert.match(stdout, /#27\b.*approved.*waits for .*#28\b/);
    });

    it('status names only the issues still open as what the plan waits for', async () => {
      const approved = await approveBlocked(['api#12', '#28']);
      assert.equal(approved.exitCode, 0, approved.stderr);
      const close = (repo: string, number: number): void => {
        const found = api.issue(repo, number);
        assert.ok(found !== undefined);
        found.state = 'closed';
      };
      close('acme/api', 12);
      const { stdout: one } = await run(['status'], githubReadsOf(api));
      assert.match(one, /#27\b.*approved.*waits for .*#28\b/);
      assert.doesNotMatch(one, /waits for .*api#12\b/);
      close(BREWERY, 28);
      const { stdout: none } = await run(['status'], githubReadsOf(api));
      assert.match(none, /#27\b.*approved/);
      assert.doesNotMatch(none, /waits for/);
    });

    it('is given by the Barkeeper with the right plan, as approve is', async () => {
      append(store, grantsOf(['plan']));
      const result = await approveBlocked(['api#12'], ['--reason', REASON], {
        surface: BARKEEPER,
      });
      assert.equal(result.exitCode, 0, result.stderr);
      const approved = store
        .eventsAfter(0)
        .map(({ event }) => event)
        .find(({ type }) => type === 'batch.approved');
      assert.partialDeepStrictEqual(approved, {
        via: 'barkeeper',
        blockedBy: [{ repo: 'acme/api', issue: 12 }],
      });
    });

    it('is refused to the Barkeeper without the right plan, and approves nothing', async () => {
      const result = await approveBlocked(['api#12'], ['--reason', REASON], {
        surface: BARKEEPER,
      });
      assert.equal(result.exitCode, 1, `${result.stdout}${result.stderr}`);
      assert.match(result.stderr, /no right plan/);
      const types = store.eventsAfter(0).map(({ event }) => event.type);
      assert.ok(!types.includes('batch.approved'), types.join(' '));
    });
  });

  describe('lauter (ADR 0286, #589)', () => {
    it('is a command of the registry that changes state, on a batch', () => {
      const lauter = commands.find(({ name }) => name === 'lauter');
      assert.equal(lauter?.changesState, true);
      assert.deepStrictEqual(lauter?.positionals, ['issue']);
    });

    it("hands the batch to brew's driver, as the person who issued it, from where", async () => {
      const issued: unknown[] = [];
      const brew: CliContext['brew'] = async (input, by) => {
        issued.push(input, by);
        return ok('');
      };
      const result = await run(['lauter', '27', '--as', 'night', '--via', 'plugin'], { brew });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepStrictEqual(issued, [
        { command: 'lauter', issue: { issue: 27 }, as: 'night' },
        { by: 'ada', via: 'plugin' },
      ]);
    });
  });

  describe('pause and continue (ADR 0202)', () => {
    it('pauses an order, recorded with who, from where and why', async () => {
      const result = await run(['pause', '#23', '--why', 'lunch']);
      assert.deepStrictEqual(
        result,
        ok(
          '#23 paused: nothing new of it starts, and what runs ends at its next convenient point\n',
        ),
      );
      assert.deepStrictEqual(appended(1), [
        eventBuilders['order.paused']({
          order: { issue: 23 },
          why: 'lunch',
          by: 'ada',
          via: 'terminal',
        }),
      ]);
    });

    it('takes --by as a local time in the zone of the machine, recorded in UTC with that zone', async () => {
      const result = await run(['pause', '23', '--by', '17:30']);
      assert.deepStrictEqual(
        result,
        ok(
          '#23 paused: nothing new of it starts, and what runs ends at its next convenient point; what still runs at 15:30 UTC (17:30 Europe/Brussels, 15 October) is stopped\n',
        ),
      );
      assert.deepStrictEqual(appended(1), [
        eventBuilders['order.paused']({
          order: { issue: 23 },
          stopAt: '2026-10-15T15:30:00.000Z',
          zone: 'Europe/Brussels',
          by: 'ada',
          via: 'terminal',
        }),
      ]);
    });

    it('pauses the whole Brewery and its intake with --all, and takes --by as a duration', async () => {
      const result = await run(['pause', '--all', '--by', '20m'], { surface: 'plugin' });
      assert.deepStrictEqual(
        result,
        ok(
          'The Brewery is paused: nothing new starts and nothing is ordered, and what runs ends at its next convenient point; what still runs at 12:20 UTC (14:20 Europe/Brussels, 15 October) is stopped\n',
        ),
      );
      assert.deepStrictEqual(appended(1), [
        eventBuilders['order.paused']({
          by: 'ada',
          via: 'plugin',
          stopAt: iso(20),
          zone: 'Europe/Brussels',
        }),
      ]);
    });

    it('refuses neither or both of an order and --all, and a --by it cannot read, appending nothing', async () => {
      const before = lastId();
      for (const argv of [
        ['pause'],
        ['pause', '23', '--all'],
        ['continue'],
        ['continue', '23', '--all'],
        ['pause', '23', '--by', 'tonight'],
      ]) {
        const result = await run(argv);
        assert.equal(result.exitCode, 2, argv.join(' '));
        assert.match(result.stderr, /^foedrum (pause|continue): invalid </, argv.join(' '));
      }
      assert.equal(lastId(), before);
    });

    it('refuses an order with no batch that has not ended', async () => {
      assert.deepStrictEqual(
        await run(['pause', '#40']),
        refused('pause', 'there is no batch of #40 that has not ended to pause'),
      );
    });

    it('continues an order, and the whole Brewery with --all', async () => {
      await run(['pause', '23']);
      assert.deepStrictEqual(
        await run(['continue', '#23'], { user: () => 'grace' }),
        ok('#23 continues\n'),
      );
      assert.deepStrictEqual(appended(1), [
        eventBuilders['order.continued']({ order: { issue: 23 }, by: 'grace', via: 'terminal' }),
      ]);
      await run(['pause', '--all']);
      assert.deepStrictEqual(await run(['continue', '--all']), ok('The Brewery continues\n'));
    });

    it('refuses to continue an order that is not paused', async () => {
      assert.deepStrictEqual(
        await run(['continue', '23']),
        refused('continue', '#23 is not paused'),
      );
    });

    it('replays the pause of all that held a batch since before it was ordered, and none lifted before', async () => {
      await run(['pause', '--all', '--why', 'last week']);
      await run(['continue', '--all']);
      await run(['pause', '--all', '--why', 'release day']);
      assert.equal((await run(['order', '#99'])).exitCode, 0);
      const replay = (await run(['replay', '99'])).stdout;
      assert.match(replay, /order\.paused +\{"by":"ada","via":"terminal","why":"release day"\}/);
      assert.doesNotMatch(replay, /last week|order\.continued/);
    });

    it('shows a pause in status and replay, with the pause and continue events that held the batch', async () => {
      await run(['pause', '23', '--why', 'lunch']);
      await run(['pause', '21']);
      assert.match(
        (await run(['status'])).stdout,
        /23-1 +#23 +running +plan #1 started; paused by ada: lunch/,
      );
      const replay = (await run(['replay', '23'])).stdout;
      assert.match(
        replay,
        /order\.paused +\{"order":\{"issue":23\},"by":"ada","via":"terminal","why":"lunch"\}/,
      );
      assert.doesNotMatch(replay, /"issue":21/);
      assert.match(replay, / {2}paused {2}by ada: lunch\n/);
      await run(['continue', '23']);
      const after = (await run(['replay', '23'])).stdout;
      assert.match(after, /order\.continued/);
      assert.doesNotMatch(after, / {2}paused {2}/);
    });

    it('replay shows the pause of a batch on tap that status shows', async () => {
      // Paused while it brews, as a pause is refused for an order whose batches are all on tap.
      const opened = openedOnTap('100-1');
      const paused = eventBuilders['order.paused']({
        order: { issue: 100 },
        by: 'ann',
        via: 'terminal',
        why: 'end of the day',
      });
      store.withTransaction((tx) => {
        for (const event of [...opened.slice(0, -1), paused, ...opened.slice(-1)]) tx.append(event);
      });
      assert.match((await run(['status'])).stdout, /100-1 [^\n]*paused by ann: end of the day/);
      const replay = (await run(['replay', '100'])).stdout;
      assert.match(replay, / {2}paused {2}by ann: end of the day\n/);
    });
  });

  describe('wind-down (#1239)', () => {
    /** Orders #28 and routes it to pint: a second batch that brews, beside 23-1. */
    const brewing28 = (): void => {
      const log = createCommandLog({ store, recipes });
      const issue = (command: Parameters<typeof log.issue>[0]) =>
        assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
      issue({ kind: 'order', batchId: '28-1', order: { issue: 28 } });
      issue({ kind: 'route', batchId: '28-1', recipe: 'pint', reason: 'label', source: 'label' });
    };
    /** Winds the Brewery down, with serve running as the context says. */
    const windDown = async (): Promise<void> => {
      const result = await run(['wind-down']);
      assert.equal(result.exitCode, 0, result.stderr);
    };
    /** Only an interactive brew holds the work root: no serve, so no Cellar lock. */
    const onlyInteractive = { driverRuns: (owner?: string) => owner === undefined };
    const windingDown = 'winding down: 2 batches still brewing';

    it('records who wound the Brewery down and from where, while serve runs', async () => {
      const result = await run(['wind-down'], { surface: 'plugin', user: () => 'grace' });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.match(result.stdout, /winding down/i);
      assert.deepStrictEqual(appended(1), [windDownStarted({ by: 'grace', via: 'plugin' })]);
    });

    it('is refused with why while no serve runs, appending nothing', async () => {
      const before = lastId();
      const result = await run(['wind-down'], { driverRuns: () => false });
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /^foedrum wind-down: .*foedrum serve/);
      assert.equal(lastId(), before);
    });

    it('is refused while only an interactive brew runs, which is a driver but not serve', async () => {
      const before = lastId();
      const result = await run(['wind-down'], onlyInteractive);
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /^foedrum wind-down: .*foedrum serve/);
      assert.equal(lastId(), before);
    });

    it('says on the first line of status how many batches still brew, and that nothing new starts', async () => {
      brewing28();
      await windDown();
      const [first] = (await run(['status'])).stdout.split('\n');
      assert.equal(first, `${windingDown}, nothing new starts; serve stops when none brews`);
    });

    it('leaves a person’s commands on the batches as they were', async () => {
      await windDown();
      assert.deepStrictEqual(await run(['retry', '22']), ok('#22 brewing: plan #2 scheduled\n'));
      assert.deepStrictEqual(
        await run(['answer', '21', 'sqlite', 'no, drop it']),
        ok('#21 brewing: plan #2 scheduled\n'),
      );
    });

    it('says nothing of a wind-down in status while none winds: regression test', async () => {
      brewing28();
      const { stdout } = await run(['status']);
      assert.doesNotMatch(stdout, /winding down/);
      assert.match(stdout, /28-1 +#28 +ready/);
    });
  });

  describe('status: the limits that hold (ADR 0217)', () => {
    const config =
      (fields = {}) =>
      () =>
        BreweryConfig.parse(
          breweryConfig({ brewery: 'acme/brewery', users: ['ada'], repositories: {}, ...fields }),
        );
    const limited = () =>
      fakeRecipes({ pint: { ...fakeRecipe({ steps: ['plan', 'implement'] }), concurrency: 1 } });

    it('prints each limit that holds above the board, read from foedrum.jsonc and the recipes', async () => {
      // Of the six orders only #23 brews; the others wait for a person.
      const result = await run(['status'], { config: config({ openOrders: 1 }), recipes: limited });
      assert.equal(result.exitCode, 0);
      assert.match(
        result.stdout,
        /^recipe pint: 1 of 1 at once \(23-1\); its next orders wait\nopen orders: 1 of 1 \(#23\); new orders wait\n\n6 batches\n/,
      );
    });

    it('says a check waits for a check slot under the cap foedrum.jsonc sets (ADR 0526)', async () => {
      const later = '2026-10-15T13:00:00.000Z';
      store.withTransaction((tx) => {
        for (const event of [
          ...stepBatch('91-1', { deadlineAt: later, startedAt: t0.toISOString() }),
          ...stepBatch('92-1', { deadlineAt: later }),
        ]) {
          tx.append(event);
        }
      });
      const result = await run(['status'], {
        config: config({ checkConcurrency: 1 }),
        recipes: () => checkRecipes,
      });
      assert.match(result.stdout, /92-1 .*green #1 waits for a check slot \(1 of 1 running\)/);
    });

    describe('the check slots as the driver counts them (ADR 0526)', () => {
      const later = '2026-10-15T13:00:00.000Z';
      const earlier = '2026-10-15T12:30:00.000Z';
      const started = t0.toISOString();
      const slotConfig = (checkConcurrency: number) => config({ checkConcurrency, openOrders: 20 });
      /** `count` check batches from 81-1 whose green runs. */
      const running = (count: number): void => {
        store.withTransaction((tx) => {
          for (let n = 0; n < count; n++) {
            for (const event of stepBatch(`${81 + n}-1`, {
              deadlineAt: later,
              startedAt: started,
            })) {
              tx.append(event);
            }
          }
        });
      };
      const scheduled = (batchId: string, deadlineAt: string): void => {
        store.withTransaction((tx) => {
          for (const event of stepBatch(batchId, { deadlineAt })) tx.append(event);
        });
      };
      const lease = (batchId: string): void => {
        store.withTransaction((tx) =>
          tx.putBatchLease({ batchId, owner: 'cellar', expiresAt: new Date(iso(30)) }),
        );
      };
      const mutating = (batchId: string): void => {
        store.withTransaction((tx) => {
          for (const event of stepBatch(batchId, {
            recipe: 'planned',
            deadlineAt: later,
            startedAt: started,
          })) {
            tx.append(event);
          }
        });
      };
      const board = async (overrides: Partial<CliContext>): Promise<string> => {
        const result = await run(['status'], { recipes: () => checkRecipes, ...overrides });
        assert.equal(result.exitCode, 0, result.stderr);
        return result.stdout;
      };

      it("counts a running attempt that the driver's takesCheckSlot names toward the cap", async () => {
        mutating('91-1');
        scheduled('92-1', later);
        const stdout = await board({
          config: slotConfig(1),
          takesCheckSlot: () => (ref) => ref.batchId === '91-1' && ref.stepId === 'plan',
        });
        assert.match(stdout, /92-1 .*green #1 waits for a check slot \(1 of 1 running\)/);
      });

      it('counts no brewer step toward the cap when no step takes a slot besides the checks: regression test', async () => {
        mutating('91-1');
        scheduled('92-1', later);
        const stdout = await board({ config: slotConfig(1), takesCheckSlot: () => () => false });
        assert.match(stdout, /92-1 .*ready /);
        assert.doesNotMatch(stdout, /waits for a check slot/);
      });

      it('counts the slots under the cap serve runs with and says foedrum.jsonc names another', async () => {
        running(2);
        scheduled('93-1', later);
        const stdout = await board({
          config: slotConfig(4),
          servedCheckConcurrency: () => 2,
        });
        assert.match(
          stdout,
          /93-1 .*green #1 waits for a check slot \(2 of 2 running; checkConcurrency 4 takes effect at serve's next tick\)/,
        );
      });

      it('names the cap foedrum.jsonc sets when it is lower than the cap serve runs with', async () => {
        running(4);
        scheduled('93-1', later);
        const stdout = await board({
          config: slotConfig(2),
          servedCheckConcurrency: () => 4,
        });
        assert.match(
          stdout,
          /93-1 .*green #1 waits for a check slot \(4 of 4 running; checkConcurrency 2 takes effect at serve's next tick\)/,
        );
      });

      it("says nothing of a cap that takes effect at serve's next tick when serve runs with the cap foedrum.jsonc sets: regression test", async () => {
        running(2);
        scheduled('93-1', later);
        const stdout = await board({
          config: slotConfig(2),
          servedCheckConcurrency: () => 2,
        });
        assert.match(stdout, /93-1 .*green #1 waits for a check slot \(2 of 2 running\)/);
        assert.doesNotMatch(stdout, /takes effect/);
      });

      it('holds a check back only behind the checks a driver would start: a batch no driver holds takes no place', async () => {
        running(1);
        scheduled('92-1', earlier);
        scheduled('93-1', later);
        lease('93-1');
        const stdout = await board({ config: slotConfig(2) });
        assert.match(stdout, /93-1 .*ready /);
        assert.doesNotMatch(stdout, /waits for a check slot/);
      });

      it('holds a check back behind an earlier check whose batch a driver holds: regression test', async () => {
        running(1);
        scheduled('92-1', earlier);
        scheduled('93-1', later);
        lease('92-1');
        lease('93-1');
        const stdout = await board({ config: slotConfig(2) });
        assert.match(stdout, /93-1 .*green #1 waits for a check slot \(1 of 2 running\)/);
      });
    });

    it('holds at 3 open orders when foedrum.jsonc names no openOrders', async () => {
      const log = createCommandLog({ store, recipes });
      for (const issue of [28, 29]) {
        const batchId = `${issue}-1`;
        for (const command of [
          { kind: 'order', batchId, order: { issue } },
          { kind: 'route', batchId, recipe: 'pint', reason: 'label', source: 'label' },
        ] as const) {
          assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
        }
      }
      const result = await run(['status'], { config: config(), recipes: () => recipes });
      assert.match(
        result.stdout,
        /^open orders: 3 of 3 \(#23, #28, #29\); new orders wait\n\n8 batches\n/,
      );
    });

    it('prints the board and one line when foedrum.jsonc or the recipes do not load', async () => {
      const broken = () => {
        throw new Error('foedrum.jsonc: "openOrders" must be at most 20\nand more');
      };
      for (const overrides of [
        { config: broken, recipes: limited },
        { config: config(), recipes: broken },
      ]) {
        const result = await run(['status'], overrides);
        assert.equal(result.exitCode, 0);
        assert.match(
          result.stdout,
          /^the limits could not be read: foedrum\.jsonc: "openOrders" must be at most 20\n\n6 batches\n/,
        );
      }
    });

    it('reads neither foedrum.jsonc nor the recipes while no batch is Ordered, Brewing, Conditioning or Stuck', async () => {
      for (const issue of ['21', '22', '23', '24', '25', '26']) {
        assert.equal((await run(['cancel', issue])).exitCode, 0, issue);
      }
      const recipes = () => {
        throw new Error('the recipes were loaded');
      };
      const result = await run(['status', '--all'], { recipes });
      assert.equal(result.exitCode, 0);
      assert.match(result.stdout, /^6 batches\n/);
    });
  });

  describe('a paused order and a continue at the open-order limit (ADR 0464)', () => {
    const config = (openOrders: number) => () =>
      BreweryConfig.parse(
        breweryConfig({ brewery: 'acme/brewery', users: ['ada'], repositories: {}, openOrders }),
      );
    /** Of the six orders of the fixture only #23 holds a slot; 28-1 brews on top of it. */
    const brewing28 = (): void => {
      const log = createCommandLog({ store, recipes });
      for (const command of [
        { kind: 'order', batchId: '28-1', order: { issue: 28 } },
        { kind: 'route', batchId: '28-1', recipe: 'pint', reason: 'label', source: 'label' },
      ] as const) {
        assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
      }
    };
    const full = 'open orders: 1 of 1 (#23); new orders wait';
    const statusLines = async (openOrders: number): Promise<string[]> =>
      (await run(['status'], { config: config(openOrders) })).stdout.split('\n');

    it('leaves a paused order that has nothing running out of the open orders status names', async () => {
      brewing28();
      assert.equal((await run(['pause', '28'])).exitCode, 0);
      assert.ok((await statusLines(1)).includes(full));
    });

    it('records a continue at the limit and says the order waits for a slot, and that pausing another order frees one', async () => {
      brewing28();
      await run(['pause', '28']);
      const result = await run(['continue', '28'], { config: config(1) });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.match(result.stdout, /^#28 continues\b.*\bwaits for a slot\b/);
      assert.match(result.stdout, /pausing another order frees one/);
      assert.deepStrictEqual(
        appended(3).filter((event) => event.type === 'order.continued'),
        [eventBuilders['order.continued']({ order: { issue: 28 }, by: 'ada', via: 'terminal' })],
      );
    });

    it('says in status that the continued order waits for a slot, and counts only the holders', async () => {
      brewing28();
      await run(['pause', '28']);
      await run(['continue', '28'], { config: config(1) });
      const lines = await statusLines(1);
      assert.ok(lines.includes(full), lines.join('\n'));
      assert.ok(
        lines.some((line) => /#28\b.*\bwaits for a slot\b/.test(line)),
        lines.join('\n'),
      );
    });

    it('says nothing of a wait for a continue below the limit, which starts at once', async () => {
      brewing28();
      await run(['pause', '28']);
      assert.deepStrictEqual(
        await run(['continue', '28'], { config: config(2) }),
        ok('#28 continues\n'),
      );
      const lines = await statusLines(2);
      assert.ok(
        lines.includes('open orders: 2 of 2 (#23, #28); new orders wait'),
        lines.join('\n'),
      );
      assert.doesNotMatch(lines.join('\n'), /waits for a slot/);
    });
  });

  describe('a usage limit (ADR 1597)', () => {
    const summary =
      'claude hit its weekly limit, which resets 3:45pm: no request goes through until then, so switch the agent or wait, then retry the step';
    /** 23-1's plan hits claude's weekly limit. */
    const limitHit = (): void => {
      const decision = createCommandLog({ store, recipes }).issue(
        {
          kind: 'finish',
          batchId: '23-1',
          stepId: 'plan',
          attempt: 1,
          ending: {
            kind: 'blocked',
            blockerKind: 'environment',
            summary,
            outOfTokens: { kind: 'window', limit: 'weekly', resets: '3:45pm' },
          },
        },
        t0,
      );
      assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    };

    it('leaves the batch Stuck on the environment with what the engineer does, in stuck and status', async () => {
      limitHit();
      const stuck = (await run(['stuck'])).stdout;
      assert.match(
        partsOf(blockOf(stuck, '23-1')).happened ?? '',
        new RegExp(
          `blocked at plan \\(environment\\): ${summary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`,
        ),
      );
      const config = () =>
        BreweryConfig.parse(
          breweryConfig({
            brewery: 'acme/brewery',
            users: ['ada'],
            repositories: {},
            openOrders: 20,
          }),
        );
      assert.doesNotMatch((await run(['status'], { config })).stdout, /Usage window/);
    });

    it('records no usage window event for it: nothing holds the other brewers', async () => {
      const before = lastId();
      limitHit();
      const types = store
        .eventsAfter(before)
        .map(({ event }) => event.type)
        .sort();
      assert.deepStrictEqual(types, ['batch.stuck', 'step.finished']);
    });

    it('records the same two events for a spend limit, which no window ever followed: regression test', async () => {
      const before = lastId();
      const decision = createCommandLog({ store, recipes }).issue(
        {
          kind: 'finish',
          batchId: '23-1',
          stepId: 'plan',
          attempt: 1,
          ending: {
            kind: 'blocked',
            blockerKind: 'environment',
            summary:
              "claude hit its org's monthly spend limit: no request goes through until the limit is raised, then retry the step",
          },
        },
        t0,
      );
      assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
      const types = store
        .eventsAfter(before)
        .map(({ event }) => event.type)
        .sort();
      assert.deepStrictEqual(types, ['batch.stuck', 'step.finished']);
    });

    it('lets a person retry the Stuck step at once, with no reopen to wait for', async () => {
      limitHit();
      assert.equal((await run(['retry', '23'])).exitCode, 0);
      assert.equal(
        store
          .eventsAfter(0)
          .filter(({ event }) => event.type === 'step.scheduled' && event.batchId === '23-1')
          .length,
        2,
      );
    });
  });

  describe('stop (ADR 0205)', () => {
    it('makes the brewing batch of an order Stuck stopped, recorded with who, from where and why', async () => {
      assert.deepStrictEqual(
        await run(['stop', '#23', '--why', 'lunch']),
        ok('#23 stopped: #23 is Stuck at plan; foedrum retry continues it\n'),
      );
      assert.deepStrictEqual(appended(1), [
        eventBuilders['batch.stuck']({
          at: '2026-10-15T12:00:00.000Z',
          batchId: '23-1',
          reason: { kind: 'stopped', stepId: 'plan', by: 'ada', via: 'terminal', why: 'lunch' },
          options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
          remindAt: iso(2 * 24 * 60),
        }),
      ]);
    });

    it('refuses an order with no brewing batch, and no order or --all, appending nothing', async () => {
      const before = lastId();
      assert.deepStrictEqual(
        await run(['stop', '21']),
        refused('stop', 'there is no brewing batch of #21 to stop'),
      );
      for (const argv of [['stop'], ['stop', '--all']]) {
        const result = await run(argv);
        assert.equal(result.exitCode, 2, argv.join(' '));
        assert.match(result.stderr, /^foedrum stop: /, argv.join(' '));
      }
      assert.equal(lastId(), before);
    });

    it('shows a stopped batch in stuck, status and replay, with who and why', async () => {
      await run(['stop', '23', '--why', 'lunch'], { surface: 'plugin' });
      const said = /stopped at plan: lunch/;
      const { stdout: stuck } = await run(['stuck']);
      assert.match(stuck, /^23-1 +#23 +waiting for you: stopped by ada \(retry or cancel\)$/m);
      const { happened, options } = partsOf(blockOf(stuck, '23-1'));
      assert.match(happened ?? '', /at plan: lunch/);
      assert.deepStrictEqual(
        options.map((line) => line.split(' ').slice(0, 3).join(' ')),
        [
          'foedrum retry 23',
          'foedrum skip 23',
          'foedrum recipe 23',
          'foedrum rewind 23',
          'foedrum cancel 23',
        ],
      );
      assert.match(
        (await run(['status'])).stdout,
        /23-1 +#23 +waiting for you +stopped by ada \(retry or cancel\): [^\n]*at plan: lunch[^\n]* \(foedrum stuck\)\n/,
      );
      assert.match((await run(['replay', '23'])).stdout, said);
    });

    it('names the agent only in the line of a stopped batch typed with --as: no person and no surface', async () => {
      await run(['stop', '23', '--why', 'lunch', '--as', 'foedrum-consultant'], {
        surface: 'plugin',
      });
      const { stdout: stuck } = await run(['stuck']);
      assert.match(
        partsOf(blockOf(stuck, '23-1')).happened ?? '',
        /stopped at plan by foedrum-consultant: lunch/,
      );
      assert.doesNotMatch(stuck, /\bvia\b/);
    });

    it('is continued by retry, from the step it stopped', async () => {
      await run(['stop', '23']);
      assert.deepStrictEqual(await run(['retry', '23']), ok('#23 brewing: plan #2 scheduled\n'));
    });

    it("names each batch it stops, a sub-order's too, and shows a stop without a reason as such", async () => {
      const log = createCommandLog({ store, recipes });
      for (const command of [
        {
          kind: 'record',
          event: eventBuilders['order.decomposed']({
            batchId: '23-1',
            subOrders: [{ issue: 30, repo: 'acme/api' }],
            dependencies: [],
          }),
        },
        { kind: 'order', batchId: '30-1', order: { issue: 30 }, parentBatchId: '23-1' },
        { kind: 'route', batchId: '30-1', recipe: 'pint', reason: 'label', source: 'label' },
      ] satisfies Parameters<typeof log.issue>[0][]) {
        assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
      }
      assert.deepStrictEqual(
        await run(['stop', '23']),
        ok(
          '#23 stopped: #23 is Stuck at plan, #30 is Stuck at plan; foedrum retry continues each\n',
        ),
      );
      assert.match(
        (await run(['stuck'])).stdout,
        /23-1 +#23 +waiting for you: stopped by ada \(retry or cancel\)\n(?:.*\n)*? {2}what happened: [^\n]*at plan\n/,
      );
    });
  });

  describe('--via (ADR 0125)', () => {
    it('records the plugin as the surface of a command the plugin runs', async () => {
      assert.deepStrictEqual(await run(['cancel', '23', '--via', 'plugin']), ok('#23 cancelled\n'));
      assert.deepStrictEqual(appended(1), [
        eventBuilders['batch.cancelled']({
          at: '2026-10-15T12:00:00.000Z',
          batchId: '23-1',
          by: 'ada',
          via: 'plugin',
        }),
      ]);
    });

    it('takes --via=terminal over the surface it is given, and the answers around it', async () => {
      const argv = ['answer', '21', '--via=terminal', 'sqlite', 'yes'];
      assert.equal((await run(argv, { surface: 'plugin' })).exitCode, 0);
      const [answered] = appended(3);
      assert.equal(answered?.type === 'input.received' && answered.via, 'terminal');
      assert.deepStrictEqual(
        answered?.type === 'input.received' && answered.answers.map(({ answer }) => answer),
        ['sqlite', 'yes'],
      );
    });

    it('reads every argument after -- as an answer, as the plugin passes them', async () => {
      const argv = ['answer', '21', '--via', 'plugin', '--', '-h', '--via=terminal'];
      assert.equal((await run(argv)).exitCode, 0);
      const [answered] = appended(3);
      assert.deepStrictEqual(
        answered?.type === 'input.received' && [
          answered.via,
          answered.answers.map(({ answer }) => answer),
        ],
        ['plugin', ['-h', '--via=terminal']],
      );
    });

    it('passes the surface to brew, which records it on what it makes', async () => {
      const issued: unknown[] = [];
      const brew: CliContext['brew'] = async (_input, by) => {
        issued.push(by);
        return ok('');
      };
      assert.equal((await run(['brew', '21', '--via', 'plugin'], { brew })).exitCode, 0);
      assert.deepStrictEqual(issued, [{ by: 'ada', via: 'plugin' }]);
    });

    it('is taken by a read-only command too', async () => {
      assert.equal((await run(['stuck', '--via', 'plugin'])).exitCode, 0);
    });

    it('names no surface the terminal cannot speak for, and appends nothing', async () => {
      const before = lastId();
      for (const via of ['comment', 'dashboard', 'Plugin', '']) {
        assert.deepStrictEqual(await run(['cancel', '23', `--via=${via}`]), {
          exitCode: 2,
          stdout: '',
          stderr: `foedrum cancel: --via takes plugin or terminal, not ${JSON.stringify(via)}\n`,
        });
      }
      assert.deepStrictEqual(await run(['cancel', '23', '--via']), {
        exitCode: 2,
        stdout: '',
        stderr: 'foedrum cancel: --via needs a value\n',
      });
      assert.equal(lastId(), before);
    });
  });

  // `--as` of brew, mash, lauter and takeover names the driver, which stays as it is: these
  // tests use the commands that have no option of that name.
  describe('--as, who typed the command for the user (ADR 1873)', () => {
    const consultant = 'foedrum-consultant';
    const refusal = /^foedrum cancel: --as [^\n]*\n$/;

    it('records by as the user and the name, on the line and in the event', async () => {
      assert.deepStrictEqual(
        await run(['cancel', '23', '--as', consultant]),
        ok(`#23 cancelled: by ${consultant}\n`),
      );
      assert.deepStrictEqual(appended(1), [
        eventBuilders['batch.cancelled']({
          at: '2026-10-15T12:00:00.000Z',
          batchId: '23-1',
          by: `ada as ${consultant}`,
          via: 'terminal',
        }),
      ]);
    });

    it('takes --as=<name> beside --via, each changing only its own half', async () => {
      assert.deepStrictEqual(
        await run(['cancel', '23', `--as=${consultant}`, '--via', 'plugin']),
        ok(`#23 cancelled: by ${consultant}\n`),
      );
    });

    it('names the agent only in the reply of a cancel: no person and no surface', async () => {
      const reply = await run(['cancel', '23', '--as', consultant, '--via', 'plugin']);
      assert.equal(reply.exitCode, 0);
      assert.equal(reply.stdout, '#23 cancelled: by foedrum-consultant\n');
      assert.doesNotMatch(reply.stdout, /\bada\b|\bvia\b|terminal|plugin/);
    });

    it('records the name on an answer, and leaves the answers as they were typed', async () => {
      const argv = ['answer', '21', '--as', consultant, 'sqlite', 'yes'];
      assert.equal((await run(argv)).exitCode, 0);
      const [answered] = appended(3);
      assert.deepStrictEqual(
        answered?.type === 'input.received' && [
          answered.by,
          answered.via,
          answered.answers.map(({ answer }) => answer),
        ],
        [`ada as ${consultant}`, 'terminal', ['sqlite', 'yes']],
      );
    });

    it('hands the composed name to resume, and the command only what it already had', async () => {
      const calls: unknown[][] = [];
      const resume: CliContext['resume'] = async (...args) => {
        calls.push(args);
        return ok('');
      };
      assert.equal((await run(['resume', '21', '--as', consultant], { resume })).exitCode, 0);
      assert.deepStrictEqual(calls, [
        [
          { batch: '21-1', step: undefined },
          { by: `ada as ${consultant}`, via: 'terminal' },
        ],
      ]);
    });

    it('is taken by a read-only command too', async () => {
      assert.equal((await run(['stuck', '--as', consultant])).exitCode, 0);
    });

    it('takes letters of either case, digits, -, _ and .', async () => {
      assert.deepStrictEqual(
        await run(['cancel', '23', '--as', 'Night-Shift_2.0']),
        ok('#23 cancelled: by Night-Shift_2.0\n'),
      );
    });

    it('takes a name of 40 characters', async () => {
      const name = 'a'.repeat(40);
      assert.deepStrictEqual(
        await run(['cancel', '23', '--as', name]),
        ok(`#23 cancelled: by ${name}\n`),
      );
    });

    it('refuses a name of 41 characters with one line and exit code 2, and appends nothing', async () => {
      const before = lastId();
      const result = await run(['cancel', '23', '--as', 'a'.repeat(41)]);
      assert.equal(result.exitCode, 2);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, refusal);
      assert.equal(lastId(), before);
    });

    it('refuses a name that is not one word of the allowed characters, and appends nothing', async () => {
      const before = lastId();
      const bad = ['', 'two words', ' lead', 'a/b', 'a:b', 'a,b', 'né', 'a\nb', 'a b as c'];
      for (const name of bad) {
        for (const argv of [
          ['cancel', '23', '--as', name],
          ['cancel', '23', `--as=${name}`],
        ]) {
          const result = await run(argv);
          assert.equal(result.exitCode, 2, JSON.stringify(argv));
          assert.equal(result.stdout, '', JSON.stringify(argv));
          assert.match(result.stderr, refusal, JSON.stringify(argv));
        }
      }
      assert.equal(lastId(), before);
    });

    it('refuses --as without a value', async () => {
      const before = lastId();
      assert.deepStrictEqual(await run(['cancel', '23', '--as']), {
        exitCode: 2,
        stdout: '',
        stderr: 'foedrum cancel: --as needs a value\n',
      });
      assert.equal(lastId(), before);
    });

    it('records by as the user alone without --as', async () => {
      assert.deepStrictEqual(await run(['cancel', '23']), ok('#23 cancelled\n'));
      assert.deepStrictEqual(appended(1), [
        eventBuilders['batch.cancelled']({
          at: '2026-10-15T12:00:00.000Z',
          batchId: '23-1',
          by: 'ada',
          via: 'terminal',
        }),
      ]);
    });
  });

  describe('answer', () => {
    it('answers the questions in the order they were asked, and resumes the step', async () => {
      assert.deepStrictEqual(
        await run(['answer', '21', 'sqlite', 'no, drop it']),
        ok('#21 brewing: plan #2 scheduled\n'),
      );
      assert.deepStrictEqual(
        appended(3)[0],
        eventBuilders['input.received']({
          batchId: '21-1',
          stepId: 'plan',
          by: 'ada',
          via: 'terminal',
          answers: [
            { q: 'Which database should the cache use?', answer: 'sqlite' },
            { q: 'Keep the old endpoint?', answer: 'no, drop it' },
          ],
        }),
      );
    });

    it('answers continue to a batch whose issue changed since its approval (ADR 0368)', async () => {
      const batchId = 'app-31';
      const log = createCommandLog({ store, recipes });
      for (const command of [
        { kind: 'order', batchId, order: { issue: 31, repo: 'acme/app' } },
        { kind: 'route', batchId, recipe: 'pint', reason: 'label', source: 'label' },
        {
          kind: 'order_changed',
          batchId,
          stepId: 'plan',
          attempt: 1,
          changes: [{ what: 'body', by: 'mallory', at: '2026-11-10T11:00:00Z' }],
          more: 0,
          upTo: '2026-11-10T11:00:00Z',
        },
      ] satisfies Parameters<typeof log.issue>[0][]) {
        assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
      }
      // Its Brewery issue is not open, so the order goes by its target issue.
      const config = () =>
        BreweryConfig.parse(
          breweryConfig({
            brewery: 'acme/brewery',
            users: ['ada'],
            repositories: { 'acme/app': repositoryConfig({ alias: 'app' }) },
          }),
        );
      assert.equal((await run(['answer', 'app#31', 'continue'], { config })).exitCode, 0);
      assert.deepStrictEqual(
        appended(3)[0],
        eventBuilders['order.approved']({
          batchId,
          upTo: '2026-11-10T11:00:00Z',
          by: 'ada',
          via: 'terminal',
        }),
      );
    });

    it('answers stop to a batch whose push was refused, and refuses a second word (ADR 0418)', async () => {
      const batchId = '27-1';
      const log = createCommandLog({ store, recipes });
      const tip = 'c'.repeat(40);
      for (const command of [
        { kind: 'order', batchId, order: { issue: 27 } },
        { kind: 'route', batchId, recipe: 'pint', reason: 'label', source: 'label' },
        { kind: 'record', event: eventBuilders['step.started']({ batchId, stepId: 'plan' }) },
        {
          kind: 'finish',
          batchId,
          stepId: 'plan',
          attempt: 1,
          ending: {
            kind: 'blocked',
            blockerKind: 'environment',
            summary: 'the push of batch 27-1 stopped before anything left the machine',
            refused: {
              commit: tip,
              findings: [
                { commit: tip, place: 'notes/aws.txt', line: 3, kind: 'AWS access key id' },
              ],
            },
          },
        },
      ] satisfies Parameters<typeof log.issue>[0][]) {
        assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
      }
      const before = lastId();
      assert.deepStrictEqual(
        await run(['answer', '27', 'stop', 'now']),
        refused(
          'answer',
          '#27 asked 1 question; give one answer to each, in order: foedrum answer 27 allow "..." or foedrum answer 27 stop',
        ),
      );
      assert.equal(lastId(), before);
      assert.equal((await run(['answer', '27', 'stop'])).exitCode, 0);
      assert.deepStrictEqual(
        appended(1)[0],
        eventBuilders['batch.cancelled']({
          at: '2026-10-15T12:00:00.000Z',
          batchId,
          by: 'ada',
          via: 'terminal',
        }),
      );
    });

    /** Batch `batchId` of issue 28, Stuck as push_refused at its plan step on the push of `tip`. */
    const refusedAt = (batchId: string, tip: string): void => {
      const log = createCommandLog({ store, recipes });
      for (const command of [
        { kind: 'order', batchId, order: { issue: 28 } },
        { kind: 'route', batchId, recipe: 'pint', reason: 'label', source: 'label' },
        { kind: 'record', event: eventBuilders['step.started']({ batchId, stepId: 'plan' }) },
        {
          kind: 'finish',
          batchId,
          stepId: 'plan',
          attempt: 1,
          ending: {
            kind: 'blocked',
            blockerKind: 'environment',
            summary: 'the push of batch 28-1 stopped before anything left the machine',
            refused: {
              commit: tip,
              findings: [
                { commit: tip, place: 'notes/aws.txt', line: 3, kind: 'AWS access key id' },
              ],
            },
          },
        },
      ] satisfies Parameters<typeof log.issue>[0][]) {
        assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
      }
    };

    it('answers allow with a reason to a batch whose push was refused, recording who and why (ADR 0420)', async () => {
      const tip = 'e'.repeat(40);
      refusedAt('28-1', tip);
      assert.equal((await run(['answer', '28', 'allow', 'a fake token', 'in a test'])).exitCode, 0);
      const [allowed, resumed] = appended(3);
      assert.deepStrictEqual(
        allowed,
        eventBuilders['push.allowed']({
          batchId: '28-1',
          stepId: 'plan',
          commit: tip,
          why: 'a fake token in a test',
          by: 'ada',
          via: 'terminal',
        }),
      );
      assert.equal(resumed?.type, 'batch.resumed');
    });

    it('refuses allow with an empty reason or none, saying what to type (ADR 0420)', async () => {
      refusedAt('28-1', 'e'.repeat(40));
      const before = lastId();
      for (const words of [['allow', ''], ['allow'], ['allow', ' ']]) {
        assert.deepStrictEqual(
          await run(['answer', '28', ...words]),
          refused('answer', 'allow takes a reason: foedrum answer 28 allow "<why>"'),
          JSON.stringify(words),
        );
      }
      assert.equal(lastId(), before);
    });

    it('takes allow as a plain answer from a batch that asks other questions (ADR 0420)', async () => {
      assert.deepStrictEqual(
        await run(['answer', '21', 'allow', 'no']),
        ok('#21 brewing: plan #2 scheduled\n'),
      );
      assert.deepStrictEqual(
        (appended(3)[0] as Extract<Event, { type: 'input.received' }>).answers.map(
          ({ answer }) => answer,
        ),
        ['allow', 'no'],
      );
    });

    it('refuses an empty answer after allow to a batch that asks other questions, appending nothing', async () => {
      const before = lastId();
      for (const blank of ['', ' ']) {
        assert.deepStrictEqual(
          await run(['answer', '21', 'allow', blank]),
          refused('answer', 'an answer must not be empty'),
          JSON.stringify(blank),
        );
      }
      assert.equal(lastId(), before);
    });

    it('refuses too few or too many answers, appending nothing', async () => {
      const before = lastId();
      const reason =
        '#21 asked 2 questions; give one answer to each, in order: foedrum answer 21 "<answer 1>" "<answer 2>" [--note "<text>"]';
      assert.deepStrictEqual(await run(['answer', '21', 'sqlite']), refused('answer', reason));
      assert.deepStrictEqual(
        await run(['answer', '21', 'sqlite', 'no', 'and more']),
        refused('answer', reason),
      );
      assert.equal(lastId(), before);
    });

    it('refuses a batch that asked nothing', async () => {
      assert.deepStrictEqual(
        await run(['answer', '22', 'sqlite']),
        refused('answer', 'batch 22-1 does not offer answer'),
      );
      assert.deepStrictEqual(
        await run(['answer', '23', 'sqlite']),
        refused('answer', 'batch 23-1 is brewing; answer needs it stuck'),
      );
    });

    it('refuses a missing or blank answer as a command line error', async () => {
      const missing = await run(['answer', '21']);
      assert.equal(missing.exitCode, 2);
      assert.equal(missing.stdout, '');
      // It says what is missing, and the line of the stop batch 21 waits at.
      assert.match(missing.stderr, /^foedrum answer: missing <answers>/);
      assert.ok(
        missing.stderr.includes('foedrum answer 21 "<answer 1>" "<answer 2>" [--note "<text>"]'),
        missing.stderr,
      );
      assert.deepStrictEqual(await run(['answer', '21', 'sqlite', ' ']), {
        exitCode: 2,
        stdout: '',
        stderr: 'foedrum answer: invalid <answers> " ": Must not be empty\n',
      });
    });

    it('shows the form of every stop when no batch is named, each with --note', async () => {
      const before = lastId();
      const result = await run(['answer']);
      assert.equal(result.exitCode, 2);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /^foedrum answer: missing <issue>/);
      for (const line of [
        'foedrum answer <issue> "<answer 1>" "<answer 2>" [--note "<text>"]',
        'foedrum answer <issue> fix <numbers> ignore <numbers> [--note "<text>"]',
        'foedrum answer <issue> 1,3 [--note "<text>"]',
        'foedrum answer <issue> none [--note "<text>"]',
      ]) {
        assert.ok(result.stderr.includes(line), `${line} is not in:\n${result.stderr}`);
      }
      assert.equal(lastId(), before);
    });

    describe('the open findings of a findings stop (ADR 0469)', () => {
      // One Taster whose findings go back to implement once; then a step after it.
      const ale = fakeRecipes({
        ale: fakeRecipe({
          steps: ['implement', 'taste', 'tidy'],
          routes: { taste: { findings: 'implement' } },
          maxRounds: 1,
        }),
      });
      /** Batch 31-1 of ale, Stuck at taste after its one round back, the two findings open. */
      const findingsStop = (): void => {
        const batchId = '31-1';
        const log = createCommandLog({ store, recipes: ale });
        const issue = (command: Parameters<typeof log.issue>[0]) =>
          assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
        const attempt = (stepId: string, number: number, ending: Ending) => {
          issue({
            kind: 'record',
            event: eventBuilders['step.started']({ batchId, stepId, attempt: number }),
          });
          issue({ kind: 'finish', batchId, stepId, attempt: number, ending });
        };
        const done: Ending = { kind: 'succeeded', output: null };
        const changes = findingsEnding();
        issue({ kind: 'order', batchId, order: { issue: 31 } });
        issue({ kind: 'route', batchId, recipe: 'ale', reason: 'label', source: 'label' });
        attempt('implement', 1, done);
        attempt('taste', 1, changes);
        attempt('implement', 2, done);
        attempt('taste', 2, changes);
        assert.equal(log.state().batches.get(batchId)?.lane.kind, 'stuck');
      };
      const withAle = { recipes: () => ale };
      /** The events a command appended after `before`. */
      const since = (before: number): Event[] =>
        store.eventsAfter(before).map(({ event }) => event);
      const scheduled = (before: number) =>
        since(before).filter((event) => event.type === 'step.scheduled');

      it('sends the batch back for the findings marked fix, though the route used its rounds', async () => {
        findingsStop();
        const before = lastId();
        assert.deepStrictEqual(
          await run(['answer', '31', 'fix', '1', 'ignore', '2'], withAle),
          ok('#31 brewing: implement #3 scheduled\n'),
        );
        assert.deepStrictEqual(scheduled(before), [
          eventBuilders['step.scheduled']({
            batchId: '31-1',
            stepId: 'implement',
            attempt: 3,
            deadlineAt: iso(60),
            route: { from: 'taste', why: 'findings' },
          }),
        ]);
      });

      it('takes the ignore list left out when every finding is marked fix', async () => {
        findingsStop();
        const before = lastId();
        assert.deepStrictEqual(
          await run(['answer', '31', 'fix', '1,2'], withAle),
          ok('#31 brewing: implement #3 scheduled\n'),
        );
        assert.equal(scheduled(before).length, 1);
      });

      it('goes on to the next step when every finding is marked ignore', async () => {
        findingsStop();
        const before = lastId();
        assert.deepStrictEqual(
          await run(['answer', '31', 'ignore', '1,2'], withAle),
          ok('#31 brewing: tidy #1 scheduled\n'),
        );
        assert.deepStrictEqual(
          scheduled(before).map((event) => event.type === 'step.scheduled' && event.stepId),
          ['tidy'],
        );
      });

      it("gives the fix round the person's --note", async () => {
        findingsStop();
        const note = 'Start with the poll, and keep the helper as it is';
        const result = await run(
          ['answer', '31', 'fix', '1', 'ignore', '2', '--note', note],
          withAle,
        );
        assert.equal(result.exitCode, 0, result.stderr);
        const batch = fold(store.eventsAfter(0).map(({ event }) => event)).batches.get('31-1');
        assert.ok(batch !== undefined);
        const input = rewindNoteOf(batch, { batchId: '31-1', stepId: 'implement', attempt: 3 });
        assert.ok(input !== undefined, 'the fix round gets no note input');
        assert.ok(input.text.includes(note), input.text);
      });

      it('refuses a blank --note as a command line error', async () => {
        findingsStop();
        assert.deepStrictEqual(
          await run(['answer', '31', 'fix', '1', 'ignore', '2', '--note', ' '], withAle),
          {
            exitCode: 2,
            stdout: '',
            stderr: 'foedrum answer: invalid <note> " ": Must not be empty\n',
          },
        );
      });

      it('shows the form of this stop when no answer is given, appending nothing', async () => {
        findingsStop();
        const before = lastId();
        const result = await run(['answer', '31'], withAle);
        assert.equal(result.exitCode, 2);
        assert.equal(result.stdout, '');
        assert.match(result.stderr, /^foedrum answer: missing <answers>/);
        assert.ok(
          result.stderr.includes(
            'foedrum answer 31 fix <numbers> ignore <numbers> [--note "<text>"]',
          ),
          result.stderr,
        );
        assert.ok(!result.stderr.includes('<answer 1>'), 'the form of a question');
        assert.equal(lastId(), before);
      });

      it('refuses a finding in neither list, in both, or that is not open, with the line to type, appending nothing', async () => {
        findingsStop();
        const before = lastId();
        const lines: [string[], number][] = [
          [['fix', '1'], 2],
          [['fix', '1,2', 'ignore', '2'], 2],
          [['fix', '1,3', 'ignore', '2'], 3],
        ];
        for (const [words, number] of lines) {
          const result = await run(['answer', '31', ...words], withAle);
          assert.equal(result.exitCode, 1, words.join(' '));
          assert.equal(result.stdout, '');
          assert.match(
            result.stderr,
            new RegExp(
              `^foedrum answer: [\\s\\S]*finding ${number}\\b[\\s\\S]*foedrum answer 31 fix`,
            ),
            words.join(' '),
          );
        }
        assert.equal(lastId(), before);
      });

      it('takes fix and ignore as plain answers from a batch that asks questions: regression test', async () => {
        assert.deepStrictEqual(
          await run(['answer', '21', 'fix', 'ignore']),
          ok('#21 brewing: plan #2 scheduled\n'),
        );
        assert.deepStrictEqual(
          (appended(3)[0] as Extract<Event, { type: 'input.received' }>).answers.map(
            ({ answer }) => answer,
          ),
          ['fix', 'ignore'],
        );
      });
    });
  });

  describe('recipe', () => {
    it('brews the batch with another recipe from its first step', async () => {
      assert.deepStrictEqual(
        await run(['recipe', '22', 'stout', 'the plan needs an analysis']),
        ok('#22 brewing: analyze #1 scheduled\n'),
      );
      assert.deepStrictEqual(appended(3).slice(0, 2), [
        recipeChosenBy.human({
          batchId: '22-1',
          recipe: 'stout',
          recipeType: 'brew',
          reason: 'the plan needs an analysis',
          by: 'ada',
          via: 'terminal',
        }),
        eventBuilders['batch.resumed']({
          batchId: '22-1',
          by: 'ada',
          via: 'terminal',
          action: 'recipe',
        }),
      ]);
    });

    it('refuses a recipe the Brewery does not have', async () => {
      assert.deepStrictEqual(
        await run(['recipe', '22', 'porter', 'why not']),
        refused('recipe', 'the Brewery has no recipe porter'),
      );
    });

    it("brews an issue's live batch with another recipe, by the issue (ADR 0240)", async () => {
      assert.deepStrictEqual(
        await run(['recipe', '#22', 'stout', 'the plan needs an analysis']),
        ok('#22 brewing: analyze #1 scheduled\n'),
      );
      assert.deepStrictEqual(
        appended(3)[0],
        recipeChosenBy.human({
          batchId: '22-1',
          recipe: 'stout',
          recipeType: 'brew',
          reason: 'the plan needs an analysis',
          by: 'ada',
          via: 'terminal',
        }),
      );
    });

    it("applies the batch's effects once the choice is recorded, and says what they left (ADR 0355)", async () => {
      const applied: string[] = [];
      const applyEffects = async (batchId: string) => {
        applied.push(batchId);
        return ['effects line'];
      };
      assert.deepStrictEqual(
        await run(['recipe', '22', 'stout', 'the plan needs an analysis'], { applyEffects }),
        ok('#22 brewing: analyze #1 scheduled\neffects line\n'),
      );
      assert.deepStrictEqual(applied, ['22-1']);
    });

    it("applies the effects of an issue's batch chosen by its number (ADR 0355)", async () => {
      const applied: string[] = [];
      const applyEffects = async (batchId: string) => {
        applied.push(batchId);
        return ['effects line'];
      };
      assert.deepStrictEqual(
        await run(['recipe', '#22', 'stout', 'the plan needs an analysis'], { applyEffects }),
        ok('#22 brewing: analyze #1 scheduled\neffects line\n'),
      );
      assert.deepStrictEqual(applied, ['22-1']);
    });

    it('names the recipe label and status comment as what its effects wait on (ADR 0355)', async () => {
      const named: (string | undefined)[] = [];
      const applyEffects = async (_batchId: string, waiting?: string) => {
        named.push(waiting);
        return [];
      };
      await run(['recipe', '22', 'stout', 'the plan needs an analysis'], { applyEffects });
      assert.deepStrictEqual(named, ['the recipe label and status comment']);
    });

    it('applies no effects for a choice it refused (ADR 0355)', async () => {
      const applyEffects = async () => assert.fail('nothing was chosen');
      assert.deepStrictEqual(
        await run(['recipe', '#23', 'stout', 'the plan needs an analysis'], { applyEffects }),
        refused('recipe', '#23 is brewing; foedrum stop 23 first, then change its recipe'),
      );
      assert.deepStrictEqual(
        await run(['recipe', '22', 'porter', 'why not'], { applyEffects }),
        refused('recipe', 'the Brewery has no recipe porter'),
      );
    });

    it('foedrum recipe orders past an id the archive holds', async () => {
      // Issue 30 was brewed as 30-1 and archived.
      const archived = () => new Set(['30-1']);
      const chosen = await run(['recipe', '#30', 'stout', 'the plan needs an analysis'], {
        archived,
      });
      assert.equal(chosen.exitCode, 0, chosen.stderr);
      const ordered = store
        .eventsAfter(0)
        .map(({ event }) => event)
        .find((event) => event.type === 'batch.ordered' && event.order.issue === 30);
      assert.equal(ordered?.type === 'batch.ordered' && ordered.batchId, '30-2');
    });

    it('refuses an issue whose batch is brewing, naming foedrum stop, and appends nothing', async () => {
      const before = lastId();
      assert.deepStrictEqual(
        await run(['recipe', '#23', 'stout', 'the plan needs an analysis']),
        refused('recipe', '#23 is brewing; foedrum stop 23 first, then change its recipe'),
      );
      assert.equal(lastId(), before);
    });
  });

  describe('when no driver holds the Brewery (#1174)', () => {
    const idle = { driverRuns: () => false };
    /** The last line of a command that left a batch nothing runs: `n` is the number to brew. */
    const nothingRuns = (n: string): string =>
      `nothing runs it until foedrum serve or foedrum brew ${n}\n`;

    it('retry says on its last line that nothing runs the batch until serve or brew', async () => {
      assert.deepStrictEqual(
        await run(['retry', '22'], idle),
        ok(`#22 brewing: plan #2 scheduled\n${nothingRuns('22')}`),
      );
    });

    it('skip says on its last line that nothing runs the batch until serve or brew', async () => {
      assert.deepStrictEqual(
        await run(['skip', '22'], idle),
        ok(`#22 brewing: implement #1 scheduled\n${nothingRuns('22')}`),
      );
    });

    it('answer says on its last line that nothing runs the batch until serve or brew', async () => {
      assert.deepStrictEqual(
        await run(['answer', '21', 'sqlite', 'no, drop it'], idle),
        ok(`#21 brewing: plan #2 scheduled\n${nothingRuns('21')}`),
      );
    });

    it('recipe says on its last line that nothing runs the batch until serve or brew', async () => {
      assert.deepStrictEqual(
        await run(['recipe', '22', 'stout', 'the plan needs an analysis'], idle),
        ok(`#22 brewing: analyze #1 scheduled\n${nothingRuns('22')}`),
      );
    });

    it('recipe says it after the lines of its effects, and after the order it placed', async () => {
      const applyEffects = async () => ['effects line'];
      assert.deepStrictEqual(
        await run(['recipe', '#30', 'pint', 'the plan has one sub-order'], {
          ...idle,
          applyEffects,
        }),
        ok(`ordered #30\n#30 brewing: plan #1 scheduled\neffects line\n${nothingRuns('30')}`),
      );
    });

    it('says nothing of it when a driver holds the Brewery: regression test', async () => {
      const running = { driverRuns: () => true };
      assert.deepStrictEqual(
        await run(['retry', '22'], running),
        ok('#22 brewing: plan #2 scheduled\n'),
      );
      assert.deepStrictEqual(
        await run(['recipe', '21', 'stout', 'the plan needs an analysis'], running),
        ok('#21 brewing: analyze #1 scheduled\n'),
      );
    });

    // A `foedrum brew` of one batch holds a lock of its own, named by its session, and the lease of
    // the batch it drives: only a driver that runs the batch counts (#1753).
    const brewing = (batchId: string, owner: string): void =>
      store.withTransaction((tx) =>
        tx.putBatchLease({ batchId, owner, expiresAt: new Date(iso(3)) }),
      );
    const locksOf =
      (...owners: string[]) =>
      (owner?: string): boolean =>
        owner === undefined || owners.includes(owner);

    it('says it when the only driver that runs is a brew of another batch (#1753)', async () => {
      brewing('23-1', 'session-7');
      assert.deepStrictEqual(
        await run(['retry', '24'], { driverRuns: locksOf('session-7') }),
        ok(`#24 brewing: plan #2 scheduled\n${nothingRuns('24')}`),
      );
    });

    it('says nothing of it when a brew drives that same batch: regression test', async () => {
      brewing('24-1', 'session-7');
      assert.deepStrictEqual(
        await run(['retry', '24'], { driverRuns: locksOf('session-7') }),
        ok('#24 brewing: plan #2 scheduled\n'),
      );
    });

    it('says nothing of it when serve runs, though it holds no lease of the batch yet: regression test', async () => {
      assert.deepStrictEqual(
        await run(['retry', '24'], { driverRuns: locksOf('cellar') }),
        ok('#24 brewing: plan #2 scheduled\n'),
      );
    });

    it('says nothing of it for a command it refused: regression test', async () => {
      assert.deepStrictEqual(
        await run(['retry', '23'], idle),
        refused('retry', 'batch 23-1 is brewing; retry needs it stuck'),
      );
      assert.deepStrictEqual(
        await run(['recipe', '22', 'porter', 'why not'], idle),
        refused('recipe', 'the Brewery has no recipe porter'),
      );
    });
  });

  describe("the Brewery's own files, checked before recipe and order record anything (#1174)", () => {
    const problems = [
      'models.jsonc: not valid JSON',
      'foedrum.jsonc: list the GitHub users who may order work under "users"',
    ];
    const broken = { setupProblems: async () => problems };
    const refusedWithEach = (command: string): CliResult => ({
      exitCode: 1,
      stdout: '',
      stderr: problems.map((problem) => `foedrum ${command}: ${problem}\n`).join(''),
    });
    const noEffects = { applyEffects: async () => assert.fail('nothing was chosen') };

    it('recipe refuses with each problem, for a batch and for an issue it would order, and records nothing', async () => {
      const before = lastId();
      assert.deepStrictEqual(
        await run(['recipe', '22', 'stout', 'the plan needs an analysis'], {
          ...broken,
          ...noEffects,
        }),
        refusedWithEach('recipe'),
      );
      assert.deepStrictEqual(
        await run(['recipe', '#30', 'pint', 'the plan has one sub-order'], {
          ...broken,
          ...noEffects,
        }),
        refusedWithEach('recipe'),
      );
      assert.equal(lastId(), before);
    });

    it('order refuses with each problem and records nothing', async () => {
      const before = lastId();
      assert.deepStrictEqual(await run(['order', '#30'], broken), refusedWithEach('order'));
      assert.equal(lastId(), before);
    });

    it('recipe and order go on when the files pass: regression test', async () => {
      const passing = { setupProblems: async () => [] };
      assert.deepStrictEqual(
        await run(['recipe', '22', 'stout', 'the plan needs an analysis'], passing),
        ok('#22 brewing: analyze #1 scheduled\n'),
      );
      assert.deepStrictEqual(
        await run(['order', '#30'], passing),
        ok('#30 ordered: to be routed by 2026-10-15 13:00 UTC\n'),
      );
    });

    it('retry and cancel look at no Brewery file: regression test', async () => {
      const looksAtNothing = {
        setupProblems: async () => assert.fail('retry and cancel check no Brewery file'),
      };
      assert.deepStrictEqual(
        await run(['retry', '22'], looksAtNothing),
        ok('#22 brewing: plan #2 scheduled\n'),
      );
      assert.deepStrictEqual(await run(['cancel', '23'], looksAtNothing), ok('#23 cancelled\n'));
    });
  });

  describe('rewind', () => {
    it('takes the batch back to a step with the commit of each repository', async () => {
      assert.deepStrictEqual(
        await run(['rewind', '22', 'plan', `acme/app=${SHA}`, `acme/lib=${'e'.repeat(40)}`]),
        ok('#22 brewing: plan #2 scheduled\n'),
      );
      assert.deepStrictEqual(
        appended(2)[0],
        eventBuilders['batch.rewound']({
          batchId: '22-1',
          toStepId: 'plan',
          by: 'ada',
          via: 'terminal',
          shas: { 'acme/app': SHA, 'acme/lib': 'e'.repeat(40) },
        }),
      );
    });

    it('records --note on the rewind, as the person typed it (ADR 0470)', async () => {
      const note = 'The Taster found the empty list unhandled; fix it before anything else';
      assert.deepStrictEqual(
        await run(['rewind', '22', 'plan', `acme/app=${SHA}`, '--note', note]),
        ok('#22 brewing: plan #2 scheduled\n'),
      );
      assert.deepStrictEqual(
        appended(2)[0],
        eventBuilders['batch.rewound']({
          batchId: '22-1',
          toStepId: 'plan',
          by: 'ada',
          via: 'terminal',
          shas: { 'acme/app': SHA },
          note,
        }),
      );
    });

    it('takes --note before the commits too (ADR 0470)', async () => {
      assert.deepStrictEqual(
        await run([
          'rewind',
          '22',
          'plan',
          '--note',
          'start from the order again',
          `acme/app=${SHA}`,
        ]),
        ok('#22 brewing: plan #2 scheduled\n'),
      );
      assert.deepStrictEqual(
        appended(2)[0],
        eventBuilders['batch.rewound']({
          batchId: '22-1',
          toStepId: 'plan',
          by: 'ada',
          via: 'terminal',
          shas: { 'acme/app': SHA },
          note: 'start from the order again',
        }),
      );
    });

    it('refuses a blank --note as a command line error (ADR 0470)', async () => {
      assert.deepStrictEqual(
        await run(['rewind', '22', 'plan', `acme/app=${SHA}`, '--note', ' ']),
        {
          exitCode: 2,
          stdout: '',
          stderr: 'foedrum rewind: invalid <note> " ": Must not be empty\n',
        },
      );
    });

    it('refuses a commit that names no repository or no commit of at least 7 hex characters, as a command line error (ADR 0459)', async () => {
      const invalid = (value: string) => ({
        exitCode: 2,
        stdout: '',
        stderr: `foedrum rewind: invalid <commits> "${value}": Must be owner/name=<commit of at least 7 hex characters>\n`,
      });
      assert.deepStrictEqual(await run(['rewind', '22', 'plan', 'acme/app']), invalid('acme/app'));
      assert.deepStrictEqual(
        await run(['rewind', '22', 'plan', `acme/app=${SHA}`, 'acme/lib=main']),
        invalid('acme/lib=main'),
      );
    });

    it('refuses a commit of 6 hex characters, as a command line error, and records nothing (ADR 0459)', async () => {
      const before = lastId();
      assert.deepStrictEqual(await run(['rewind', '22', 'plan', 'acme/app=b3c703']), {
        exitCode: 2,
        stdout: '',
        stderr:
          'foedrum rewind: invalid <commits> "acme/app=b3c703": Must be owner/name=<commit of at least 7 hex characters>\n',
      });
      assert.equal(lastId(), before);
    });

    describe('resolving the commits (ADR 0459)', () => {
      const short = 'b3c7031';
      const full = `${short}${'4'.repeat(33)}`;

      it('records the full sha of a short commit, which the resolver answered for it', async () => {
        const asked: (readonly (readonly [string, string])[])[] = [];
        assert.deepStrictEqual(
          await run(['rewind', '22', 'plan', `acme/app=${short}`], {
            resolveRewindCommits: async (commits) => {
              asked.push(commits);
              return { commits: [['acme/app', full]] };
            },
          }),
          ok('#22 brewing: plan #2 scheduled\n'),
        );
        assert.deepStrictEqual(asked, [[['acme/app', short]]]);
        assert.deepStrictEqual(
          appended(2)[0],
          eventBuilders['batch.rewound']({
            batchId: '22-1',
            toStepId: 'plan',
            by: 'ada',
            via: 'terminal',
            shas: { 'acme/app': full },
          }),
        );
      });

      it('records the shas of several repositories as resolved, each under its repository', async () => {
        const other = 'e'.repeat(40);
        assert.deepStrictEqual(
          await run(['rewind', '22', 'plan', `acme/app=${short}`, `acme/lib=${'e'.repeat(8)}`], {
            resolveRewindCommits: async () => ({
              commits: [
                ['acme/app', full],
                ['acme/lib', other],
              ],
            }),
          }),
          ok('#22 brewing: plan #2 scheduled\n'),
        );
        assert.deepStrictEqual((appended(2)[0] as Extract<Event, { type: 'batch.rewound' }>).shas, {
          'acme/app': full,
          'acme/lib': other,
        });
      });

      it('refuses with the reason the resolver gives and records nothing, for a full sha too', async () => {
        const before = lastId();
        const reason = `acme/app: ${full} is not a commit of its clone: fatal: Needed a single revision`;
        assert.deepStrictEqual(
          await run(['rewind', '22', 'plan', `acme/app=${full}`], {
            resolveRewindCommits: async () => ({ refused: reason }),
          }),
          refused('rewind', reason),
        );
        assert.equal(lastId(), before);
      });
    });

    it('refuses a repository named twice', async () => {
      assert.deepStrictEqual(
        await run(['rewind', '22', 'plan', `acme/app=${SHA}`, `Acme/App=${SHA}`]),
        {
          exitCode: 2,
          stdout: '',
          stderr: `foedrum rewind: invalid <commits>: Must name each repository once\n`,
        },
      );
    });

    it('refuses a step the recipe does not have', async () => {
      assert.deepStrictEqual(
        await run(['rewind', '22', 'deploy', `acme/app=${SHA}`]),
        refused('rewind', 'recipe pint has no step deploy'),
      );
    });
  });

  describe('takeover (ADR 0124)', () => {
    const leases = () => store.batchLeases(t0).map(({ batchId, owner }) => [batchId, owner]);

    it("hands a batch from the driver that holds it to --as's, recording who and from where", async () => {
      assert.deepStrictEqual(
        await run(['takeover', '22', '--as', 'ann']),
        ok(`#22 handed from cellar to ann; its effects wait until ${iso(3)}\n`),
      );
      assert.deepStrictEqual(appended(1), [
        eventBuilders['batch.taken_over']({
          batchId: '22-1',
          by: 'ada',
          via: 'terminal',
          from: 'cellar',
          to: 'ann',
          until: iso(3),
        }),
      ]);
      assert.deepStrictEqual(leases(), [['22-1', 'ann']]);
    });

    it("hands it to the Claude Code session's driver without --as, and to the Cellar with --as cellar", async () => {
      const env = { CLAUDE_CODE_SESSION_ID: 'ABC-1' };
      assert.equal((await run(['takeover', '22'], { env })).exitCode, 0);
      assert.deepStrictEqual(leases(), [['22-1', 'session-abc-1']]);
      assert.equal((await run(['takeover', '22', '--as', 'cellar'])).exitCode, 0);
      assert.deepStrictEqual(leases(), [['22-1', 'cellar']]);
    });

    it('hands it to terminal without --as outside a session (ADR 0259)', async () => {
      assert.deepStrictEqual(
        await run(['takeover', '22']),
        ok(`#22 handed from cellar to terminal; its effects wait until ${iso(3)}\n`),
      );
      assert.deepStrictEqual(leases(), [['22-1', 'terminal']]);
    });

    it('is a mistake of the command line when the session names no driver: exit 2, nothing recorded', async () => {
      const before = lastId();
      assert.deepStrictEqual(
        await run(['takeover', '22'], { env: { CLAUDE_CODE_SESSION_ID: '../x' } }),
        {
          exitCode: 2,
          stdout: '',
          stderr:
            'foedrum takeover: the Claude Code session "../x" names no driver; give --as <name>\n',
        },
      );
      assert.equal(lastId(), before);
    });

    it('refuses a batch no other driver holds', async () => {
      assert.deepStrictEqual(
        await run(['takeover', '23', '--as', 'ann']),
        refused('takeover', 'no driver holds #23; foedrum brew 23 drives it'),
      );
    });
  });
});

describe('foedrum stuck', () => {
  let store: EventStore;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
  });
  afterEach(() => store.close());

  const run = (argv: string[]): Promise<CliResult> =>
    runCli(argv, {
      cwd,
      gatherDoctorFacts: async () => linux(),
      openStore: () => ({ ...store, close: () => {} }),
      openWritableStore: () => undefined,
      recipes: () => recipes,
      brewers: () => assert.fail('no brewer files to read'),
      lenses: () => assert.fail('no lens files to read'),
      user: () => 'ada',
      surface: 'terminal',
      now: () => t0,
      zone: () => 'UTC',
      readKeptBranches: async () => assert.fail('no kept branch to read'),
      resolveRewindCommits: async () => assert.fail('no commit to resolve'),
      config: () => assert.fail('no foedrum.jsonc to read'),
      claims: () => assert.fail('no claim host to reach'),
      queue: () => assert.fail('no queue to read'),
      serve: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
      brew: async () => assert.fail('no brew here'),
      watch: async () => assert.fail('no watch here'),
      resume: async () => assert.fail('no session to resume'),
      applyEffects: async () => [],
      driverRuns: () => true,
      setupProblems: async () => [],
      init: async () => assert.fail('no init here'),
      version: () => assert.fail('no version here'),
      env: {},
    });
  const append = (...events: Event[]) =>
    store.withTransaction((tx) => {
      for (const event of events) tx.append(event);
    });
  it('says so when no batch is Stuck', async () => {
    append(
      eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 }, routeBy: iso(60) }),
    );
    assert.deepStrictEqual(await run(['stuck']), {
      exitCode: 0,
      stdout: 'No Stuck batches.\n',
      stderr: '',
    });
  });

  // Two kinds of stop: #21 and #22 missed the routing deadline, #25 asks a question.
  const twoKinds = () => {
    for (const issue of [21, 22]) {
      append(
        eventBuilders['batch.ordered']({
          batchId: `${issue}-1`,
          order: { issue },
          routeBy: iso(60),
        }),
        eventBuilders['batch.stuck']({
          batchId: `${issue}-1`,
          reason: { kind: 'routing', deadlineAt: iso(60) },
          options: ['retry', 'recipe', 'cancel'],
          remindAt: iso(2880),
        }),
      );
    }
    append(
      eventBuilders['batch.ordered']({ batchId: '25-1', order: { issue: 25 }, routeBy: iso(60) }),
      eventBuilders['batch.stuck']({
        batchId: '25-1',
        reason: { kind: 'needs_input', stepId: 'plan', questions },
        options: ['answer', 'cancel'],
        remindAt: iso(2880),
      }),
    );
  };

  it('stuck names how many kinds of past stops there are and lists none', async () => {
    twoKinds();
    const { exitCode, stdout } = await run(['stuck']);
    assert.equal(exitCode, 0);
    assert.match(stdout, /^3 Stuck batches\n/);
    assert.ok(stdout.endsWith('\n\n2 kinds of past stops: foedrum stuck --history\n'), stdout);
    assert.doesNotMatch(stdout, /resolved by a person|^ {2}#\d+ {2}\d+ stops?$/m);
  });

  it('stuck --history lists the past stops by kind', async () => {
    twoKinds();
    const { exitCode, stdout, stderr } = await run(['stuck', '--history']);
    assert.deepEqual([exitCode, stderr], [0, '']);
    assert.match(stdout, /^3 Stuck batches\n/);
    assert.match(
      stdout,
      /\n\n[^\n]+: 2 stops, 2 batches, 0 resolved by a person, 0 worked\n {2}#21 {2}1 stop\n {2}#22 {2}1 stop\n[^\n]+: 1 stop, 1 batch, 0 resolved by a person, 0 worked\n {2}#25 {2}1 stop\n$/,
    );
    assert.doesNotMatch(stdout, /kinds? of past stops/);
  });

  it('stuck says nothing of past stops when the store holds none', async () => {
    append(
      eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 }, routeBy: iso(60) }),
    );
    for (const argv of [['stuck'], ['stuck', '--history']]) {
      assert.deepEqual(
        await run(argv),
        { exitCode: 0, stdout: 'No Stuck batches.\n', stderr: '' },
        argv.join(' '),
      );
    }
  });

  it('lists each Stuck batch with what it offers and the questions it asks', async () => {
    append(
      eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 }, routeBy: iso(60) }),
      eventBuilders['batch.ordered']({ batchId: '21-1', order: { issue: 21 }, routeBy: iso(60) }),
      eventBuilders['batch.stuck']({
        batchId: '21-1',
        reason: { kind: 'needs_input', stepId: 'plan', questions },
        options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
        remindAt: iso(2880),
      }),
      eventBuilders['batch.ordered']({ batchId: '25-1', order: { issue: 25 }, routeBy: iso(60) }),
      eventBuilders['batch.stuck']({
        batchId: '25-1',
        reason: { kind: 'routing', deadlineAt: iso(60) },
        options: ['retry', 'recipe', 'cancel'],
        remindAt: iso(2880),
      }),
    );
    const { exitCode, stdout, stderr } = await run(['stuck']);
    assert.deepStrictEqual([exitCode, stderr], [0, '']);
    assert.ok(
      stdout.startsWith('2 Stuck batches\n\n21-1  #21  waiting for you: answer a question\n'),
    );
    const question = blockOf(stdout, '21-1');
    assert.ok(
      question.includes(
        '  1. Which database should the cache use? (sqlite, redis; recommended: sqlite)',
      ),
    );
    assert.ok(question.includes('  2. Keep the old endpoint? (yes, no; recommended: yes)'));
    assert.match(partsOf(question).happened ?? '', /needs input at plan/);
    assert.deepStrictEqual(
      partsOf(question).options.map((line) => line.split(' ').slice(0, 3).join(' ')),
      [
        'foedrum answer 21',
        'foedrum retry 21',
        'foedrum skip 21',
        'foedrum recipe 21',
        'foedrum rewind 21',
        'foedrum cancel 21',
      ],
    );
    const routing = partsOf(blockOf(stdout, '25-1'));
    assert.match(
      blockOf(stdout, '25-1')[0] ?? '',
      /^25-1 +#25 +waiting for you: look at a failure$/,
    );
    assert.match(routing.happened ?? '', /not routed by 2026-10-15 13:00 UTC/);
    assert.deepStrictEqual(
      routing.options.map((line) => line.split(' ').slice(0, 3).join(' ')),
      ['foedrum retry 25', 'foedrum recipe 25', 'foedrum cancel 25'],
    );
  });

  it('lists a batch waiting at a human gate, with its go to give by hand (ADR 0383)', async () => {
    const at = { batchId: '13-1', stepId: 'approval', attempt: 1 };
    append(
      eventBuilders['batch.ordered']({ batchId: '13-1', order: { issue: 13 }, routeBy: iso(60) }),
      eventBuilders['step.scheduled']({ ...at, deadlineAt: iso(60) }),
      eventBuilders['step.started']({ ...at }),
      eventBuilders['step.finished']({
        ...at,
        outcome: { kind: 'succeeded', output: { gate: 'human' } },
      }),
      eventBuilders['batch.stuck']({
        batchId: '13-1',
        reason: { kind: 'plan_review', stepId: 'approval', attempt: 1 },
        options: ['approve', 'retry', 'recipe', 'cancel'],
        remindAt: iso(2880),
      }),
    );
    const { stdout } = await run(['stuck']);
    assert.ok(
      stdout.startsWith('1 Stuck batch\n\n13-1  #13  waiting for you: give your go\n'),
      stdout,
    );
    const { happened, options } = partsOf(blockOf(stdout, '13-1'));
    assert.match(happened ?? '', /approval/);
    assert.deepStrictEqual(
      options.map((line) => line.split(' ').slice(0, 3).join(' ')),
      ['foedrum approve 13', 'foedrum retry 13', 'foedrum recipe 13', 'foedrum cancel 13'],
    );
  });

  it('lists a batch whose plan is ready for review, with what to do next by hand (#658)', async () => {
    append(
      eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: iso(60) }),
      eventBuilders['batch.stuck']({
        batchId: '12-1',
        reason: { kind: 'plan_review', stepId: 'plan', attempt: 2 },
        options: ['retry', 'recipe', 'cancel'],
        remindAt: iso(2880),
      }),
    );
    const { stdout } = await run(['stuck']);
    assert.ok(
      stdout.startsWith('1 Stuck batch\n\n12-1  #12  waiting for you: approve the plan\n'),
      stdout,
    );
    const { happened, options } = partsOf(blockOf(stdout, '12-1'));
    assert.match(happened ?? '', /plan of plan #2 is ready for your review/);
    assert.deepStrictEqual(
      options.map((line) => line.split(' ').slice(0, 3).join(' ')),
      ['foedrum retry 12', 'foedrum recipe 12', 'foedrum cancel 12'],
    );
  });

  it('says one round, that it recorded no finding, and keeps a commit the batch knows (review of #508)', async () => {
    const commit = 'c0ffee'.repeat(6).concat('c0ff');
    const step = { batchId: '12-1', stepId: 'correctness', attempt: 1 };
    append(
      eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: iso(60) }),
      eventBuilders['step.scheduled']({ ...step, deadlineAt: iso(60) }),
      eventBuilders['step.started']({
        ...step,
        worktree: { repo: 'acme/api', path: 'w', branch: 'b', commit },
      }),
      eventBuilders['batch.stuck']({
        batchId: '12-1',
        reason: {
          kind: 'blocked',
          stepId: 'correctness',
          blockerKind: 'findings',
          summary: `the Taster asks for changes: ${commit} has no deadline`,
          roundsOut: {
            rounds: 1,
            open: [
              {
                severity: 'major',
                why: `${commit} has no deadline`,
                introduced: true,
              },
            ],
            more: 0,
          },
        },
        options: ['retry', 'cancel'],
        remindAt: iso(2880),
      }),
      eventBuilders['batch.ordered']({ batchId: '13-1', order: { issue: 13 }, routeBy: iso(60) }),
      eventBuilders['batch.stuck']({
        batchId: '13-1',
        reason: {
          kind: 'blocked',
          stepId: 'implement',
          blockerKind: 'findings',
          summary: 'the test is wrong',
          roundsOut: { rounds: 1, open: [], more: 0 },
        },
        options: ['retry', 'cancel'],
        remindAt: iso(2880),
      }),
    );
    const { stdout } = await run(['stuck']);
    const lines = blockOf(stdout, '12-1');
    const open12 = lines.indexOf('  still open after 1 round:');
    assert.deepStrictEqual(lines.slice(open12, open12 + 3), [
      '  still open after 1 round:',
      `    major: ${commit} has no deadline`,
      '  Another round is unlikely to help: plan the order again, or split it.',
    ]);
    const other = blockOf(stdout, '13-1');
    const open13 = other.indexOf('  still open after 1 round: no finding was recorded');
    assert.ok(open13 > 0, other.join('\n'));
    assert.equal(
      other[open13 + 1],
      '  Another round is unlikely to help: plan the order again, or split it.',
    );
    for (const block of [lines, other]) {
      assert.match(
        partsOf(block).happened ?? '',
        /blocked at (correctness|implement) \(findings\)/,
      );
    }
  });

  it('lists the open findings of a findings route that ran out of rounds, and recommends stepping back (ADR 0192)', async () => {
    // Built at run time, so no scanner takes this file for one that holds a token.
    const token = ['ghp', 'A1b2'.repeat(9)].join('_');
    append(
      eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 }, routeBy: iso(60) }),
      eventBuilders['batch.stuck']({
        batchId: '11-1',
        reason: {
          kind: 'blocked',
          stepId: 'correctness',
          blockerKind: 'findings',
          summary: 'the Taster asks for changes: no deadline',
          roundsOut: {
            rounds: 2,
            open: [
              {
                file: 'src/poll.ts',
                line: 3,
                severity: 'major',
                why: 'no\ndeadline',
                introduced: true,
              },
              { severity: 'minor', why: 'x'.repeat(300), introduced: false },
              { severity: 'blocker', why: `Token ${token}`, introduced: true },
            ],
            more: 4,
          },
        },
        options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
        remindAt: iso(2880),
      }),
    );
    const { exitCode, stdout, stderr } = await run(['stuck']);
    assert.deepStrictEqual([exitCode, stderr], [0, '']);
    assert.ok(
      stdout.startsWith('1 Stuck batch\n\n11-1  #11  waiting for you: look at a failure\n'),
      stdout,
    );
    const lines = blockOf(stdout, '11-1');
    assert.match(
      partsOf(lines).happened ?? '',
      /blocked at correctness \(findings\): the Taster asks for changes: no deadline/,
    );
    const open = lines.indexOf('  still open after 2 rounds:');
    assert.deepStrictEqual(lines.slice(open, open + 6), [
      '  still open after 2 rounds:',
      '    major in src/poll.ts:3: no deadline',
      `    minor, there before the change: ${'x'.repeat(199)}…`,
      '    blocker: [left out: a text of step correctness that looks like a secret]',
      '    and 4 more',
      '  Another round is unlikely to help: plan the order again, or split it.',
    ]);
  });

  it('numbers the open findings of a findings stop that offers answer, and says the line to type (ADR 0469)', async () => {
    append(
      eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 }, routeBy: iso(60) }),
      eventBuilders['batch.stuck']({
        batchId: '11-1',
        reason: {
          kind: 'blocked',
          stepId: 'correctness',
          blockerKind: 'findings',
          summary: 'the Taster asks for changes: no deadline',
          roundsOut: {
            rounds: 2,
            open: [
              {
                file: 'src/poll.ts',
                line: 3,
                severity: 'major',
                why: 'no\ndeadline',
                introduced: true,
              },
              { severity: 'minor', why: 'a long name', introduced: false },
            ],
            more: 0,
          },
        },
        options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
        remindAt: iso(2880),
      }),
    );
    const { stdout } = await run(['stuck']);
    const lines = stdout.split('\n');
    const at11 = lines.indexOf('  still open after 2 rounds:');
    assert.deepStrictEqual(lines.slice(at11, at11 + 3), [
      '  still open after 2 rounds:',
      '    1. major in src/poll.ts:3: no deadline',
      '    2. minor, there before the change: a long name',
    ]);
    assert.ok(
      lines.some((line) => line.includes('foedrum answer 11 fix') && line.includes('ignore')),
      stdout,
    );
  });

  // An event of a step with no findings route has no roundsOut.
  it('lists a findings blocker without rounds as it always did, with no step-back', async () => {
    append(
      eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 }, routeBy: iso(60) }),
      eventBuilders['batch.stuck']({
        batchId: '11-1',
        reason: {
          kind: 'blocked',
          stepId: 'correctness',
          blockerKind: 'findings',
          summary: 'the Taster asks for changes: no deadline',
        },
        options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
        remindAt: iso(2880),
      }),
    );
    const { exitCode, stdout, stderr } = await run(['stuck']);
    assert.deepStrictEqual([exitCode, stderr], [0, '']);
    assert.ok(
      stdout.startsWith('1 Stuck batch\n\n11-1  #11  waiting for you: look at a failure\n'),
      stdout,
    );
    const lines = blockOf(stdout, '11-1');
    assert.match(
      partsOf(lines).happened ?? '',
      /blocked at correctness \(findings\): the Taster asks for changes: no deadline/,
    );
    assert.ok(!lines.some((line) => line.includes('still open')), lines.join('\n'));
    assert.ok(!lines.some((line) => line.includes('Another round is unlikely')), lines.join('\n'));
  });
});

describe('foedrum brewers', () => {
  let store: EventStore;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
  });
  afterEach(() => store.close());

  const source: BrewerSource = {
    brewers: [
      { name: 'planner', path: 'brewers/planner.md' },
      { name: 'coder', path: 'defaults/brewers/coder.md' },
    ],
    step: (recipe, stepId) =>
      recipe === 'pint' && stepId === 'plan' ? { brewer: 'planner' } : undefined,
  };
  const run = (argv: string[], overrides: Partial<CliContext> = {}): Promise<CliResult> =>
    runCli(argv, {
      cwd,
      gatherDoctorFacts: async () => linux(),
      openStore: () => ({ ...store, close: () => {} }),
      openWritableStore: () => assert.fail('brewers only reads (ADR 0030)'),
      recipes: () => assert.fail('brewers needs no Recipes'),
      brewers: () => source,
      lenses: () => assert.fail('brewers reads no lenses'),
      user: () => 'ada',
      surface: 'terminal',
      now: () => t0,
      zone: () => 'UTC',
      readKeptBranches: async () => assert.fail('no kept branch to read'),
      resolveRewindCommits: async () => assert.fail('no commit to resolve'),
      config: () => assert.fail('no foedrum.jsonc to read'),
      claims: () => assert.fail('no claim host to reach'),
      queue: () => assert.fail('no queue to read'),
      serve: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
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

  it("reports each brewer from the store's attempts, and appends nothing", async () => {
    store.withTransaction((tx) => {
      for (const event of [
        eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 }, routeBy: iso(60) }),
        recipeChosenBy.label({ batchId: '11-1', recipe: 'pint', reason: 'label' }),
        eventBuilders['step.scheduled']({ batchId: '11-1', stepId: 'plan', deadlineAt: iso(60) }),
        eventBuilders['step.started']({ batchId: '11-1', stepId: 'plan' }),
        eventBuilders['step.finished']({
          batchId: '11-1',
          stepId: 'plan',
          outcome: { kind: 'succeeded', output: {} },
          usage: { inputTokens: 40, outputTokens: 30, cacheReadTokens: 20, cacheWriteTokens: 10 },
        }),
      ] satisfies Event[])
        tx.append(event);
    });
    const before = store.eventsAfter(0).length;
    assert.deepStrictEqual(await run(['brewers']), {
      exitCode: 0,
      stdout: [
        'coder  defaults/brewers/coder.md',
        '  no attempts',
        'planner  brewers/planner.md',
        '  1 attempt: 1 succeeded',
        '  tokens: 40 input, 30 output, 20 cache read, 10 cache write',
        '',
      ].join('\n'),
      stderr: '',
    });
    assert.equal(store.eventsAfter(0).length, before);
  });

  it('lists the brewers with no attempts when there is no store yet', async () => {
    assert.deepStrictEqual(await run(['brewers'], { openStore: () => undefined }), {
      exitCode: 0,
      stdout: [
        'coder  defaults/brewers/coder.md',
        '  no attempts',
        'planner  brewers/planner.md',
        '  no attempts',
        '',
      ].join('\n'),
      stderr: '',
    });
  });

  it("refuses with doctor's line when the files do not load", async () => {
    const line = invalidRecipes(['brewers/planner.md: EACCES']);
    const brewers = () => {
      throw new Error(line);
    };
    assert.deepStrictEqual(await run(['brewers'], { brewers }), {
      exitCode: 1,
      stdout: '',
      stderr: `foedrum brewers: ${line}\n`,
    });
  });
});

describe('foedrum lenses (ADR 0221)', () => {
  let store: EventStore;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
  });
  afterEach(() => store.close());

  const source: LensSource = {
    lenses: [
      { name: 'diff/acceptance', path: 'defaults/lenses/diff/acceptance.md' },
      { name: 'diff/correctness', path: 'defaults/lenses/diff/correctness.md' },
    ],
    step: (recipe, stepId) =>
      recipe === 'pint' && stepId === 'correctness' ? { lens: 'diff/correctness' } : undefined,
  };
  const run = (argv: string[], overrides: Partial<CliContext> = {}): Promise<CliResult> =>
    runCli(argv, {
      cwd,
      gatherDoctorFacts: async () => linux(),
      openStore: () => ({ ...store, close: () => {} }),
      openWritableStore: () => assert.fail('lenses only reads (ADR 0030)'),
      recipes: () => assert.fail('lenses needs no Recipes'),
      brewers: () => assert.fail('lenses reads no brewers'),
      lenses: () => source,
      user: () => 'ada',
      surface: 'terminal',
      now: () => t0,
      zone: () => 'UTC',
      readKeptBranches: async () => assert.fail('no kept branch to read'),
      resolveRewindCommits: async () => assert.fail('no commit to resolve'),
      config: () => assert.fail('no foedrum.jsonc to read'),
      claims: () => assert.fail('no claim host to reach'),
      queue: () => assert.fail('no queue to read'),
      serve: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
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

  it("reports each lens from the store's rounds, and appends nothing", async () => {
    store.withTransaction((tx) => {
      for (const event of [
        eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 }, routeBy: iso(60) }),
        recipeChosenBy.label({ batchId: '11-1', recipe: 'pint', reason: 'label' }),
        eventBuilders['step.scheduled']({
          batchId: '11-1',
          stepId: 'correctness',
          deadlineAt: iso(60),
        }),
        eventBuilders['step.started']({ batchId: '11-1', stepId: 'correctness' }),
        eventBuilders['step.finished']({
          batchId: '11-1',
          stepId: 'correctness',
          outcome: {
            kind: 'failed',
            retryable: false,
            reason: 'blocked (findings): the Taster asks for changes: no deadline',
          },
          usage: { inputTokens: 40, outputTokens: 30, cacheReadTokens: 20, cacheWriteTokens: 10 },
          findings: {
            kept: [
              {
                file: 'src/poll.ts',
                line: 3,
                severity: 'major',
                why: 'no deadline',
                introduced: true,
              },
            ],
            more: 0,
          },
        }),
      ] satisfies Event[])
        tx.append(event);
    });
    const before = store.eventsAfter(0).length;
    assert.deepStrictEqual(await run(['lenses']), {
      exitCode: 0,
      stdout: [
        'diff/acceptance  defaults/lenses/diff/acceptance.md',
        '  no rounds',
        'diff/correctness  defaults/lenses/diff/correctness.md',
        '  1 round, 1 finding: 1 major',
        '  ended: 1 open',
        '  tokens: 40 input, 30 output, 20 cache read, 10 cache write',
        '',
        'By model:',
        'diff/correctness',
        '  model not recorded',
        '    1 round, 1 finding: 1 major',
        '    ended: 1 open',
        '    tokens: 40 input, 30 output, 20 cache read, 10 cache write',
        '',
      ].join('\n'),
      stderr: '',
    });
    assert.equal(store.eventsAfter(0).length, before);
  });

  it('splits each lens by the model its attempts recorded, after the report, and appends nothing (#847)', async () => {
    // Each attempt approves with no findings, at the same usage, under its own model.
    const step = { batchId: '11-1', stepId: 'correctness' };
    const approved: StepOutcome = {
      kind: 'succeeded',
      output: {
        status: 'done',
        summary: 'tasted',
        assumptions: [],
        verdict: 'approve',
        findings: [],
      },
    };
    const usage = { inputTokens: 4, outputTokens: 3, cacheReadTokens: 2, cacheWriteTokens: 1 };
    store.withTransaction((tx) => {
      for (const event of [
        eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 }, routeBy: iso(60) }),
        recipeChosenBy.label({ batchId: '11-1', recipe: 'pint', reason: 'label' }),
        eventBuilders['step.scheduled']({ ...step, attempt: 1, deadlineAt: iso(60) }),
        eventBuilders['step.started']({ ...step, attempt: 1 }),
        eventBuilders['step.finished']({
          ...step,
          attempt: 1,
          outcome: approved,
          usage,
          program: { version: '2.1.0', model: 'claude-opus-5-5' },
        }),
        eventBuilders['step.scheduled']({ ...step, attempt: 2, deadlineAt: iso(60) }),
        eventBuilders['step.started']({ ...step, attempt: 2 }),
        eventBuilders['step.finished']({
          ...step,
          attempt: 2,
          outcome: approved,
          usage,
          program: { version: '2.1.0', model: 'claude-sonnet-5-5' },
        }),
      ] satisfies Event[])
        tx.append(event);
    });
    const before = store.eventsAfter(0).length;
    assert.deepStrictEqual(await run(['lenses']), {
      exitCode: 0,
      stdout: [
        'diff/acceptance  defaults/lenses/diff/acceptance.md',
        '  no rounds',
        'diff/correctness  defaults/lenses/diff/correctness.md',
        '  2 rounds, no findings',
        '  rounds to pass: 1 (1 step)',
        '  tokens: 8 input, 6 output, 4 cache read, 2 cache write',
        '',
        'By model:',
        'diff/correctness',
        '  claude-opus-5-5',
        '    1 round, no findings',
        '    tokens: 4 input, 3 output, 2 cache read, 1 cache write',
        '  claude-sonnet-5-5',
        '    1 round, no findings',
        '    tokens: 4 input, 3 output, 2 cache read, 1 cache write',
        '',
      ].join('\n'),
      stderr: '',
    });
    assert.equal(store.eventsAfter(0).length, before);
  });

  it('lists the lenses with no rounds when there is no store yet', async () => {
    assert.deepStrictEqual(await run(['lenses'], { openStore: () => undefined }), {
      exitCode: 0,
      stdout: [
        'diff/acceptance  defaults/lenses/diff/acceptance.md',
        '  no rounds',
        'diff/correctness  defaults/lenses/diff/correctness.md',
        '  no rounds',
        '',
      ].join('\n'),
      stderr: '',
    });
  });

  it("refuses with doctor's line when the files do not load", async () => {
    const line = invalidRecipes(['lenses/diff/security.md: EACCES']);
    const lenses = () => {
      throw new Error(line);
    };
    assert.deepStrictEqual(await run(['lenses'], { lenses }), {
      exitCode: 1,
      stdout: '',
      stderr: `foedrum lenses: ${line}\n`,
    });
  });
});

describe('foedrum order: order an issue again (ADR 0105)', () => {
  let store: EventStore;
  let github: FakeGitHub;
  const config = BreweryConfig.parse(
    breweryConfig({
      brewery: 'acme/brewery',
      repositories: {
        'acme/web': repositoryConfig({ alias: 'web', intake: { labels: ['foedrum'] } }),
        'acme/docs': repositoryConfig({ alias: 'docs' }),
      },
    }),
  );
  const record = (brewery: string, issue: number): string =>
    JSON.stringify({ brewery, issue, claimedAt: iso(-60) });

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    github = fakeGitHub();
    const log = createCommandLog({ store, recipes });
    const issue = (command: Parameters<typeof log.issue>[0]) =>
      assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
    const cancel = (batchId: string) =>
      issue({ kind: 'cancel', batchId, by: 'octocat', via: 'comment' });
    const release = (batchId: string) => {
      for (const effect of ['release.label', 'release.comment', 'release.intake', 'release.ref']) {
        const key = effectKey.encode({ batchId, effect });
        issue({ kind: 'record', event: eventBuilders['effect.applied']({ key, result: null }) });
      }
    };
    // 21-1 was cancelled and 22-1 brews; web-7 was cancelled and its claim released, web-8 was
    // cancelled and its release is still due, web-9 brews.
    issue({ kind: 'order', batchId: '21-1', order: { issue: 21 } });
    cancel('21-1');
    issue({ kind: 'order', batchId: '22-1', order: { issue: 22 } });
    issue({ kind: 'route', batchId: '22-1', recipe: 'pint', reason: 'label', source: 'label' });
    for (const number of [7, 8, 9]) {
      issue({
        kind: 'order',
        batchId: `web-${number}`,
        order: { issue: number, repo: 'acme/web' },
      });
    }
    cancel('web-7');
    release('web-7');
    cancel('web-8');
    issue({ kind: 'route', batchId: 'web-9', recipe: 'pint', reason: 'label', source: 'label' });
  });
  afterEach(() => store.close());

  const context = (overrides: Partial<CliContext> = {}): CliContext => ({
    cwd,
    gatherDoctorFacts: async () => linux(),
    openStore: () => assert.fail('order opens the store for writing'),
    openWritableStore: () => ({ ...store, close: () => {} }),
    recipes: () => recipes,
    brewers: () => assert.fail('no brewer files to read'),
    lenses: () => assert.fail('no lens files to read'),
    user: () => 'ada',
    surface: 'terminal',
    now: () => t0,
    zone: () => 'UTC',
    readKeptBranches: async () => assert.fail('no kept branch to read'),
    resolveRewindCommits: async () => assert.fail('no commit to resolve'),
    config: () => config,
    claims: (given) => {
      assert.equal(given, config);
      return github.host;
    },
    queue: () => assert.fail('no queue to read'),
    serve: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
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
  const run = (argv: string[], overrides: Partial<CliContext> = {}): Promise<CliResult> =>
    runCli(argv, context(overrides));
  const lastId = () => store.lastEventId();
  const last = (): Event | undefined => store.eventsAfter(0).at(-1)?.event;
  const ok = (stdout: string): CliResult => ({ exitCode: 0, stdout, stderr: '' });
  const refused = (reason: string): CliResult => ({
    exitCode: 1,
    stdout: '',
    stderr: `foedrum order: ${reason}\n`,
  });
  const reached = (): number => [...github.calls.values()].reduce((sum, n) => sum + n, 0);
  const ordered = `ordered: to be routed by 2026-10-15 13:00 UTC`;

  it('pauses and continues a target issue by its alias, and refuses an alias foedrum.jsonc lacks (ADR 0202)', async () => {
    assert.equal((await run(['pause', 'web#9'])).exitCode, 0);
    assert.deepStrictEqual(
      last(),
      eventBuilders['order.paused']({
        order: { issue: 9, repo: 'acme/web' },
        by: 'ada',
        via: 'terminal',
      }),
    );
    assert.deepStrictEqual(await run(['continue', 'web#9']), ok('web#9 continues\n'));
    const before = lastId();
    assert.deepStrictEqual(await run(['pause', 'nope#9']), {
      exitCode: 1,
      stdout: '',
      stderr: 'foedrum pause: foedrum.jsonc names no repository with the alias nope\n',
    });
    assert.equal(lastId(), before);
  });

  describe('a target-repository issue', () => {
    it('claims it again and orders it as <alias>-<n>-<k>, recorded with who and from where', async () => {
      assert.deepStrictEqual(await run(['order', 'web#7']), ok(`web#7 ${ordered}\n`));
      assert.deepStrictEqual(
        last(),
        eventBuilders['batch.ordered']({
          batchId: 'web-7-2',
          order: { issue: 7, repo: 'acme/web' },
          routeBy: iso(60),
          at: t0.toISOString(),
          by: 'ada',
          via: 'terminal',
        }),
      );
      assert.deepStrictEqual(JSON.parse(github.refs.get('acme/web#7') ?? 'null'), {
        brewery: 'acme/brewery',
        issue: 7,
        claimedAt: t0.toISOString(),
      });
    });

    it('orders an issue whose claim is its own already', async () => {
      github.setRef('acme/web', 7, record('acme/brewery', 7));
      assert.deepStrictEqual(await run(['order', 'web#7']), ok(`web#7 ${ordered}\n`));
    });

    it('orders an issue it never brewed as <alias>-<n>', async () => {
      assert.deepStrictEqual(await run(['order', 'web#5']), ok(`web#5 ${ordered}\n`));
    });

    it('a claimed order takes a target id past one the archive holds', async () => {
      // web-5 was brewed and archived.
      const archived = () => new Set(['web-5']);
      assert.deepStrictEqual(await run(['order', 'web#5'], { archived }), ok(`web#5 ${ordered}\n`));
      const event = last();
      assert.equal(event?.type === 'batch.ordered' && event.batchId, 'web-5-2');
    });

    it('refuses an issue another Brewery holds, naming it, and appends nothing', async () => {
      const before = lastId();
      github.setRef('acme/web', 7, record('other/brewery', 7));
      assert.deepStrictEqual(
        await run(['order', 'web#7']),
        refused('acme/web#7 is claimed by other/brewery'),
      );
      github.setRef('acme/web', 7, 'not a record');
      assert.deepStrictEqual(
        await run(['order', 'web#7']),
        refused('acme/web#7 is claimed by a ref whose record cannot be read'),
      );
      assert.equal(lastId(), before);
    });

    it('refuses an order that lands while the claim waits on GitHub, and keeps the claim its own', async () => {
      const racing = {
        ...github.host,
        create: async (...args: Parameters<FakeGitHub['host']['create']>) => {
          // The intake of a running serve orders the issue meanwhile.
          const order = { issue: 7, repo: 'acme/web' };
          const log = createCommandLog({ store, recipes });
          assert.equal(
            log.issue({ kind: 'order', batchId: 'web-7-2', order }, t0).kind,
            'accepted',
          );
          return github.host.create(...args);
        },
      };
      assert.deepStrictEqual(
        await run(['order', 'web#7'], { claims: () => racing }),
        refused('acme/web#7 is still ordered'),
      );
      const event = last();
      assert.deepStrictEqual(event?.type === 'batch.ordered' && [event.batchId, event.by], [
        'web-7-2',
        undefined,
      ]);
      assert.equal(JSON.parse(github.refs.get('acme/web#7') ?? 'null').brewery, 'acme/brewery');
    });

    it('refuses an issue with a live batch before it claims anything', async () => {
      assert.deepStrictEqual(await run(['order', 'web#9']), refused('acme/web#9 is still brewing'));
      assert.equal(reached(), 0);
    });

    it("refuses with each problem of the Brewery's files before it claims anything, for order and recipe (#1174)", async () => {
      const before = lastId();
      const problems = [
        'models.jsonc: not valid JSON',
        'foedrum.jsonc: list the GitHub users who may order work under "users"',
      ];
      const setupProblems = async () => problems;
      const applyEffects = async () => assert.fail('nothing was chosen');
      const each = (command: string): CliResult => ({
        exitCode: 1,
        stdout: '',
        stderr: problems.map((problem) => `foedrum ${command}: ${problem}\n`).join(''),
      });
      assert.deepStrictEqual(await run(['order', 'web#7'], { setupProblems }), each('order'));
      assert.deepStrictEqual(
        await run(['recipe', 'web#7', 'pint', 'the plan has one sub-order'], {
          setupProblems,
          applyEffects,
        }),
        each('recipe'),
      );
      assert.equal(reached(), 0);
      assert.equal(lastId(), before);
    });

    it('refuses an issue whose last release is still due before it claims anything', async () => {
      const before = lastId();
      assert.deepStrictEqual(
        await run(['order', 'web#8']),
        refused(
          'the release of the claim of acme/web#8 is still due: foedrum serve applies it, then foedrum order web#8 again',
        ),
      );
      assert.equal(reached(), 0);
      assert.equal(lastId(), before);
    });

    it('refuses an alias foedrum.jsonc does not name', async () => {
      assert.deepStrictEqual(
        await run(['order', 'www#7']),
        refused('foedrum.jsonc names no repository with the alias www'),
      );
    });

    it('refuses a repository without an intake: nothing would mark or route its issue', async () => {
      assert.deepStrictEqual(
        await run(['order', 'docs#3']),
        refused(
          'acme/docs has no intake in foedrum.jsonc; order only issues of a repository with one',
        ),
      );
      assert.equal(reached(), 0);
    });

    it("refuses without the Brewery's name, which its claim records", async () => {
      const { brewery: _, ...nameless } = config;
      assert.deepStrictEqual(
        await run(['order', 'web#7'], { config: () => nameless }),
        refused('foedrum.jsonc: name the Brewery with "brewery": "<owner>/<name>"'),
      );
    });

    it('fails with one line when foedrum.jsonc does not load or the claim fails, appending nothing', async () => {
      const before = lastId();
      const broken = () => {
        throw new Error('foedrum.jsonc: repositories: Required');
      };
      assert.deepStrictEqual(
        await run(['order', 'web#7'], { config: broken }),
        refused('foedrum.jsonc: repositories: Required'),
      );
      const down = {
        ...github.host,
        create: async () => {
          throw new Error('gh: HTTP 502');
        },
      };
      assert.deepStrictEqual(
        await run(['order', 'web#7'], { claims: () => down }),
        refused('gh: HTTP 502'),
      );
      assert.equal(lastId(), before);
    });
  });

  describe('a Brewery issue', () => {
    const noConfig = {
      config: () => assert.fail('a Brewery issue needs no foedrum.jsonc'),
      claims: () => assert.fail('a Brewery issue is never claimed'),
    };

    for (const issue of ['#21', '21']) {
      it(`orders ${issue} again as <n>-<k>, without reading foedrum.jsonc or claiming`, async () => {
        assert.deepStrictEqual(await run(['order', issue], noConfig), ok(`#21 ${ordered}\n`));
        assert.deepStrictEqual(
          last(),
          eventBuilders['batch.ordered']({
            batchId: '21-2',
            order: { issue: 21 },
            routeBy: iso(60),
            at: t0.toISOString(),
            by: 'ada',
            via: 'terminal',
          }),
        );
      });
    }

    it('refuses an issue with a live batch', async () => {
      assert.deepStrictEqual(
        await run(['order', '#22'], noConfig),
        refused('#22 is still brewing'),
      );
    });

    it('orders an issue it never brewed as <n>-1, as its first order (ADR 0240)', async () => {
      assert.deepStrictEqual(await run(['order', '#30'], noConfig), ok(`#30 ${ordered}\n`));
    });
  });

  // web-7's Brewery issue is #40, the order the driver opened for it. Its cancel was released
  // before, so the comment on #40 and its close, which a cancel's release also does with an opened
  // Brewery issue, were applied too.
  const orderedAs40 = () => {
    const log = createCommandLog({ store, recipes });
    const record = (effect: string, result: number | string) =>
      log.issue(
        {
          kind: 'record',
          event: eventBuilders['effect.applied']({
            key: effectKey.encode({ batchId: 'web-7', effect }),
            result,
          }),
        },
        t0,
      );
    record('order.issue', 40);
    record('release.order_comment', 'done');
    record('release.order', 'done');
  };

  describe("a claimed order's Brewery issue (ADR 0240)", () => {
    it('orders the claimed issue again, as its alias form does', async () => {
      orderedAs40();
      assert.deepStrictEqual(await run(['order', '#40']), ok(`web#7 ${ordered}\n`));
      assert.deepStrictEqual(
        last(),
        eventBuilders['batch.ordered']({
          batchId: 'web-7-2',
          order: { issue: 7, repo: 'acme/web' },
          routeBy: iso(60),
          at: t0.toISOString(),
          by: 'ada',
          via: 'terminal',
        }),
      );
    });
  });

  describe('recipe by issue (ADR 0240)', () => {
    const noConfig = {
      config: () => assert.fail('a Brewery issue needs no foedrum.jsonc'),
      claims: () => assert.fail('a Brewery issue is never claimed'),
    };
    const events = (from: number): Event[] => store.eventsAfter(from).map(({ event }) => event);

    it('orders an ended issue again with the recipe, from its first step', async () => {
      const before = lastId();
      assert.deepStrictEqual(
        await run(['recipe', '#21', 'stout', 'the plan has one sub-order'], noConfig),
        ok('ordered #21\n#21 brewing: analyze #1 scheduled\n'),
      );
      const [ordering, choice] = events(before);
      assert.deepStrictEqual(
        ordering,
        eventBuilders['batch.ordered']({
          batchId: '21-2',
          order: { issue: 21 },
          routeBy: iso(60),
          at: t0.toISOString(),
          by: 'ada',
          via: 'terminal',
        }),
      );
      assert.deepStrictEqual(
        choice,
        recipeChosenBy.human({
          batchId: '21-2',
          recipe: 'stout',
          recipeType: 'brew',
          reason: 'the plan has one sub-order',
          by: 'ada',
          via: 'terminal',
        }),
      );
    });

    it('refuses an issue on tap with an open pull request, ordering nothing, and orders it with the recipe once that ended', async () => {
      // 31-1 brews pint's two steps and goes on tap.
      const log = createCommandLog({ store, recipes });
      const issue = (command: Parameters<typeof log.issue>[0]) =>
        assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
      issue({ kind: 'order', batchId: '31-1', order: { issue: 31 } });
      issue({ kind: 'route', batchId: '31-1', recipe: 'pint', reason: 'label', source: 'label' });
      for (const stepId of ['plan', 'implement']) {
        const step = { batchId: '31-1', stepId, attempt: 1 } as const;
        issue({ kind: 'record', event: eventBuilders['step.started'](step) });
        issue({ kind: 'finish', ...step, ending: { kind: 'succeeded', output: {} } });
      }
      assert.equal(log.state().batches.get('31-1')?.lane.kind, 'on_tap');
      const lane = log.state().batches.get('31-1')?.lane;
      const [pullRequest] = lane?.kind === 'on_tap' ? lane.pullRequests : [];
      assert.ok(pullRequest !== undefined, '31-1 went on tap with its pull request');
      const open = await run(['recipe', '#31', 'stout', 'the plan has one sub-order'], noConfig);
      assert.equal(open.exitCode, 1);
      assert.match(open.stderr, /is on tap with a pull request with no recorded end/);
      assert.equal(log.state().batches.has('31-2'), false);
      issue({
        kind: 'record',
        event: eventBuilders['pull_request.ended']({
          batchId: '31-1',
          pullRequest,
          state: 'closed',
        }),
      });
      const before = lastId();
      assert.deepStrictEqual(
        await run(['recipe', '#31', 'stout', 'the plan has one sub-order'], noConfig),
        ok('ordered #31\n#31 brewing: analyze #1 scheduled\n'),
      );
      assert.deepStrictEqual(
        events(before)[1],
        recipeChosenBy.human({
          batchId: '31-2',
          recipe: 'stout',
          recipeType: 'brew',
          reason: 'the plan has one sub-order',
          by: 'ada',
          via: 'terminal',
        }),
      );
    });

    it('says it ordered the issue when the recipe is then refused, as when the intake routed it first', async () => {
      // The intake routes 21-2 in the first transaction that finds it ordered, before the choice.
      const intake = createCommandLog({ store, recipes });
      let routed = false;
      const racing: EventStore = {
        ...store,
        close: () => {},
        withTransaction: (use) => {
          if (!routed && intake.state().batches.get('21-2')?.lane.kind === 'ordered') {
            const route = { batchId: '21-2', recipe: 'pint', reason: 'label' };
            const decision = intake.issue({ kind: 'route', ...route, source: 'label' }, t0);
            assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
            routed = true;
          }
          return store.withTransaction(use);
        },
      };
      assert.deepStrictEqual(
        await run(['recipe', '#21', 'stout', 'the plan has one sub-order'], {
          ...noConfig,
          openWritableStore: () => racing,
        }),
        {
          exitCode: 1,
          stdout: 'ordered #21\n',
          stderr:
            'foedrum recipe: batch 21-2 is brewing; recipe needs it ordered, conditioning or stuck\n',
        },
      );
    });

    it('orders an issue it never brewed with the recipe', async () => {
      assert.deepStrictEqual(
        await run(['recipe', '30', 'pint', 'the plan has one sub-order'], noConfig),
        ok('ordered #30\n#30 brewing: plan #1 scheduled\n'),
      );
    });

    it('claims an ended target issue again and orders it with the recipe', async () => {
      assert.deepStrictEqual(
        await run(['recipe', 'web#7', 'pint', 'the plan has one sub-order']),
        ok('ordered web#7\nweb#7 brewing: plan #1 scheduled\n'),
      );
      assert.equal(JSON.parse(github.refs.get('acme/web#7') ?? 'null')?.brewery, 'acme/brewery');
    });

    it("acts on a claimed order's batch by its Brewery issue", async () => {
      orderedAs40();
      assert.deepStrictEqual(
        await run(['recipe', '#40', 'pint', 'the plan has one sub-order']),
        ok('ordered #40\nweb#7 brewing: plan #1 scheduled\n'),
      );
    });

    it('refuses a recipe the Brewery does not have, ordering and claiming nothing', async () => {
      const before = lastId();
      for (const issue of ['#21', 'web#7']) {
        assert.deepStrictEqual(await run(['recipe', issue, 'porter', 'why not']), {
          exitCode: 1,
          stdout: '',
          stderr: 'foedrum recipe: the Brewery has no recipe porter\n',
        });
      }
      assert.equal(lastId(), before);
      assert.equal(reached(), 0);
    });

    it('refuses an issue its order refuses, with the reason, ordering and claiming nothing', async () => {
      const before = lastId();
      assert.deepStrictEqual(await run(['recipe', 'web#8', 'pint', 'why not']), {
        exitCode: 1,
        stdout: '',
        stderr:
          'foedrum recipe: the release of the claim of acme/web#8 is still due: foedrum serve applies it, then foedrum order web#8 again\n',
      });
      assert.equal(lastId(), before);
      assert.equal(reached(), 0);
    });

    it('refuses an issue it cannot read, as a mistake of the command line', async () => {
      assert.deepStrictEqual(await run(['recipe', 'web#0', 'pint', 'why']), {
        exitCode: 2,
        stdout: '',
        stderr:
          'foedrum recipe: invalid <target> "web#0": Must be <alias>#<n> of a target repository, or #<n> of the Brewery\n',
      });
    });
  });

  it('records the surface and the user it is given, as every command does', async () => {
    for (const argv of [
      ['order', 'web#7'],
      ['order', '#21'],
    ]) {
      await run(argv, { user: () => 'grace', surface: 'plugin' });
      const event = last();
      assert.deepStrictEqual(
        event?.type === 'batch.ordered' && [event.by, event.via],
        ['grace', 'plugin'],
        argv.join(' '),
      );
    }
  });

  for (const given of ['Web#7', 'web#0', 'web#', 'web-7', '#x', 'web#7x', '#-1', 'w-b#7', '']) {
    it(`refuses ${JSON.stringify(given)} as a mistake of the command line`, async () => {
      assert.deepStrictEqual(await run(['order', given]), {
        exitCode: 2,
        stdout: '',
        stderr: `foedrum order: invalid <issue> ${JSON.stringify(given)}: Must be <alias>#<n> of a target repository, or #<n> of the Brewery\n`,
      });
    });
  }

  it('fails without creating a store where there is none, and claims nothing', async () => {
    assert.deepStrictEqual(
      await run(['order', 'web#7'], { openWritableStore: () => undefined }),
      refused(`no event store at ${storePath}`),
    );
    assert.equal(reached(), 0);
  });
});
