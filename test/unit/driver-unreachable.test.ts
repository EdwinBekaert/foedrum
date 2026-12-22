// A driver that cannot reach GitHub while an attempt starts, getting its worktree, merging the base
// or preparing its brewer: it spends no attempt, waits longer before each new try, and marks the
// batch after an hour without ever making it Stuck. An in-memory store, a clock the test moves, fake
// worktrees that fail as git does, and the scripted runner, whose brewers that cannot start settle
// through the real settleAttempt. Design: docs/design/engine/drivers.md.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import type { BaseMerge } from '../../src/engine/base-merge.ts';
import { takeOver } from '../../src/engine/batch-leases.ts';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import {
  type Driver,
  type DriverNotice,
  type DriverOptions,
  openDriver,
} from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { refused } from '../../src/github/answers.ts';
import {
  createGitHubClient,
  type GitHubClient,
  GitHubRateLimited,
} from '../../src/github/client.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import type { Event } from '../../src/schemas/events.ts';
import { gitFailure, runGitWith } from '../../src/workspace/git.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { type Behaviour, behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import {
  type FakeWorktreesOptions,
  fakeWorktreeMerge,
  fakeWorktrees,
} from '../helpers/fake-worktrees.ts';
import { succeeded } from '../helpers/hand-driven.ts';
import { continueCommand, pauseCommand } from '../helpers/pause-commands.ts';

const t0 = new Date('2026-12-22T13:00:00.000Z');
const at = (seconds: number): Date => new Date(t0.getTime() + seconds * 1000);

// How git words a fetch that does not reach GitHub, and one that GitHub refuses.
const url = 'https://github.com/acme/app/';
const fetchFailed = (said: string): string => `git fetch failed: ${said}`;
const noAccess = (why: string): string => fetchFailed(`fatal: unable to access '${url}': ${why}`);
const noHost = noAccess('Could not resolve host: github.com');
/** A run of a tool that printed no answer, as the process runner reports it. */
const unanswered = (ran: Partial<Awaited<ReturnType<ExecProcess>>>): ExecProcess => {
  return async () => ({ exitCode: null, stdout: '', stderr: '', output: '', ...ran });
};
const timedOut = unanswered({ killed: 'timed-out' });
const gitTimedOut = gitFailure(await runGitWith(timedOut)('.', ['fetch'], { timeoutMs: 300_000 }));

// How the GitHub client words its failures, built by the client itself over a fake gh.
const issue = 'GET /repos/acme/app/issues/1';
const clientSays = async (
  exec: ExecProcess,
  ask = (client: GitHubClient): Promise<unknown> => client.rest('GET', '/repos/acme/app/issues/1'),
): Promise<string> => {
  try {
    await ask(createGitHubClient({ exec }));
  } catch (error) {
    if (error instanceof Error) return error.message;
    throw error;
  }
  return assert.fail('the client answered');
};
const noGh = await clientSays(
  unanswered({ exitCode: 1, stderr: 'error connecting to api.github.com\n' }),
);
const noGhHost = await clientSays(
  unanswered({
    exitCode: 1,
    stderr:
      'Post "https://api.github.com/graphql": dial tcp: lookup api.github.com: no such host\n',
  }),
  (client) => client.graphql('query { viewer { login } }', {}),
);
const ghTimedOut = await clientSays(timedOut);
const noGhLogin = await clientSays(
  unanswered({
    exitCode: 4,
    stderr: 'To get started with GitHub CLI, please run:  gh auth login\n',
  }),
);

/** The waits between tries while GitHub stays unreachable: 30 s, doubling to 10 minutes. */
const tryTimes = [0, 30, 90, 210, 450, 930, 1530, 2130];

const { cannotStart } = behave;
const running = behave.hang({ lastProgressAt: t0, turnsWithoutProgress: 0 });

const recipes = fakeRecipes({
  pint: fakeRecipe({ steps: ['plan', 'implement'] }),
  // A deadline shorter than the longest wait.
  quick: fakeRecipe({ steps: ['plan'], deadlineMs: 5 * 60_000 }),
  // Its check goes back to write when it fails.
  guarded: fakeRecipe({
    steps: ['write', 'measure'],
    checks: ['measure'],
    routes: { measure: { failed: 'write' } },
    maxRounds: 1,
  }),
  // Its green check merges the base first, under a deadline shorter than the outage.
  nip: fakeRecipe({ steps: ['implement', 'green'], merges: ['green'], deadlineMs: 5 * 60_000 }),
  // Two children side by side: one runs while the other's start fails.
  flight: fakeRecipe({ steps: ['tasting'], groups: { tasting: ['correctness', 'security'] } }),
  // Two checks alone: the deadline of the first stays the earlier one through a short wait.
  sooner: fakeRecipe({ steps: ['measure'], checks: ['measure'], deadlineMs: 5 * 60_000 }),
  later: fakeRecipe({ steps: ['measure'], checks: ['measure'] }),
});

describe('a driver that cannot reach GitHub while an attempt starts (#2131)', () => {
  let store: EventStore;
  let now: Date;
  let intake: CommandLog;
  /** The next second `tickUntil` ticks at. */
  let next: number;
  const drivers: Driver[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    now = t0;
    next = 0;
    intake = createCommandLog({ store, recipes });
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  const seconds = (): number => (now.getTime() - t0.getTime()) / 1000;
  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = intake.issue(command, now);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  const order = (batchId = 'b1', recipe = 'pint'): void => {
    accept({ kind: 'order', batchId, order: { issue: Number(batchId.slice(1)) } });
    accept({ kind: 'route', batchId, recipe, reason: 'label', source: 'label' });
  };
  /** A runner that plays what `play` gives, and the second of each start. */
  const runnerOf = (play: (ref: AttemptRef) => Behaviour = () => running) => {
    const tries: number[] = [];
    const runner = fakeBrewerRunner(({ ref }) => {
      tries.push(seconds());
      return play(ref);
    });
    const ran = (): string[] => runner.started.map(({ ref }) => ref.stepId);
    return { runner, tries, ran };
  };
  /** Worktrees whose `create` fails with what `outage` gives, and the second of each try. */
  const worktreesThat = (
    outage: (ref: AttemptRef) => string | undefined,
    options: FakeWorktreesOptions = {},
  ) => {
    const tries: number[] = [];
    const manager = fakeWorktrees({
      ...options,
      refuse: (ref) => {
        tries.push(seconds());
        return outage(ref);
      },
    });
    return { tries, worktrees: [{ repo: 'acme/app', base: 'origin/main', manager }] };
  };
  const open = async (options: Partial<DriverOptions>): Promise<Driver> => {
    const driver = await openDriver({
      store,
      runner: runnerOf().runner,
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      ...options,
    });
    drivers.push(driver);
    return driver;
  };
  /** Ticks every 30 seconds up to `until` seconds from t0, as serve ticks on. */
  const tickUntil = async (driver: Driver, until: number): Promise<void> => {
    for (; next <= until; next += 30) {
      now = at(next);
      await driver.tick();
    }
  };
  /** Ticks at these seconds from t0 alone: the moments that matter over a long outage. */
  const tickAt = async (driver: Driver, ...moments: number[]): Promise<void> => {
    for (const moment of moments) {
      now = at(moment);
      await driver.tick();
    }
  };
  /** The one run the driver started was stopped because its step's deadline passed. */
  const assertExpired = (stopped: readonly string[]): void => {
    const lane = laneOf();
    assert.ok(lane?.kind === 'stuck', `the batch is ${lane?.kind}`);
    assert.equal(lane.reason.kind, 'deadline_passed');
    assert.equal(stopped.length, 1);
  };
  const events = (): Event[] => store.eventsAfter(0).map(({ event }) => event);
  const laneOf = (batchId = 'b1') => intake.state().batches.get(batchId)?.lane;
  const marks = (): string[] =>
    events()
      .map(({ type }) => type)
      .filter((type) => type === 'batch.failing' || type === 'batch.recovered');
  const stuckEvents = (): number => events().filter(({ type }) => type === 'batch.stuck').length;

  it('spends no attempt when GitHub cannot be reached while the attempt starts', async () => {
    // Three tries meet the outage, more than the two attempts the step has; then two real failures.
    const { runner, tries } = runnerOf(() =>
      seconds() < 210 ? cannotStart(noGh) : behave.fail(true),
    );
    order();
    const driver = await open({ runner, ...worktreesThat(() => undefined) });
    await tickUntil(driver, 210);
    // The first real failure still has its retry, at once.
    assert.deepStrictEqual(tries, [0, 30, 90, 210, 210]);
    const lane = laneOf();
    assert.ok(lane?.kind === 'stuck');
    assert.equal(lane.reason.kind, 'attempts_exhausted');
  });

  it('spends no attempt and takes no onFail route when the git fetch of a worktree cannot reach GitHub', async () => {
    const measured: number[] = [];
    const { runner, ran } = runnerOf(({ stepId }) =>
      stepId === 'write' ? behave.succeed() : running,
    );
    // More failed tries than a check has attempts.
    const { worktrees } = worktreesThat((ref) => {
      if (ref.stepId !== 'measure') return undefined;
      measured.push(seconds());
      return seconds() <= 450 ? noHost : undefined;
    });
    order('b1', 'guarded');
    const driver = await open({ runner, worktrees });
    await tickUntil(driver, 930);
    assert.deepStrictEqual(measured, [0, 30, 90, 210, 450, 930]);
    assert.deepStrictEqual(ran(), ['write', 'measure']);
    assert.ok(
      !events().some((e) => e.type === 'step.scheduled' && e.stepId === 'write' && e.attempt > 1),
    );
    assert.equal(laneOf()?.kind, 'brewing');
  });

  it("waits longer before each new try while GitHub stays unreachable, and holds the step's deadline", async () => {
    const { runner, ran } = runnerOf();
    const { tries, worktrees } = worktreesThat(() => (seconds() <= 2130 ? noHost : undefined));
    order('b1', 'quick');
    const driver = await open({ runner, worktrees });
    await tickUntil(driver, 2790);
    assert.deepStrictEqual(tries, [...tryTimes, 2730]);
    assert.deepStrictEqual(ran(), ['plan']);
    assert.deepStrictEqual(runner.stopped, []);
    assert.equal(laneOf()?.kind, 'brewing');
    assert.equal(stuckEvents(), 0);
    // The start at 2730 s worked: from then the five minutes run.
    await tickUntil(driver, 3120);
    assertExpired(runner.stopped);
  });

  it("waits longer before each new try while the brewer's preparation cannot reach GitHub, and holds the step's deadline", async () => {
    const { runner, tries } = runnerOf(() => (seconds() <= 2130 ? cannotStart(noGh) : running));
    order('b1', 'quick');
    const driver = await open({ runner, ...worktreesThat(() => undefined) });
    await tickUntil(driver, 2790);
    assert.deepStrictEqual(tries, [...tryTimes, 2730]);
    assert.deepStrictEqual(runner.stopped, []);
    assert.equal(laneOf()?.kind, 'brewing');
    assert.equal(stuckEvents(), 0);
    await tickUntil(driver, 3120);
    assertExpired(runner.stopped);
  });

  it('spends no attempt while the base merge cannot reach GitHub, and waits before each new try', async () => {
    const tries: number[] = [];
    const merge: BaseMerge = {
      base: 'main',
      push: {
        baseTip: async () => {
          tries.push(seconds());
          if (seconds() <= 450) throw new Error(noHost);
          return 'b'.repeat(40);
        },
        isAncestor: async () => true,
      },
      worktree: fakeWorktreeMerge(),
    };
    const { runner, ran } = runnerOf(({ stepId }) =>
      stepId === 'implement' ? behave.succeed() : running,
    );
    order('b1', 'nip');
    const manager = fakeWorktrees();
    const worktrees = [{ repo: 'acme/app', base: 'origin/main', manager, merge }];
    const driver = await open({ runner, worktrees });
    await tickUntil(driver, 930);
    assert.deepStrictEqual(tries, [0, 30, 90, 210, 450, 930]);
    assert.deepStrictEqual(ran(), ['implement', 'green']);
    // The step's five minutes did not run out during the outage, and run once it is over.
    assert.deepStrictEqual(runner.stopped, []);
    assert.equal(laneOf()?.kind, 'brewing');
    assert.equal(stuckEvents(), 0);
    await tickUntil(driver, 1320);
    assertExpired(runner.stopped);
  });

  it("waits and tries again when a Brewery order's checkout cannot reach GitHub", async () => {
    const tries: number[] = [];
    const app = fakeWorktrees({ root: 'app-attempts' });
    const web = fakeWorktrees({
      root: 'web-attempts',
      refuseCheckout: () => {
        tries.push(seconds());
        return seconds() < 30 ? noHost : undefined;
      },
    });
    const { runner, ran } = runnerOf();
    order();
    const driver = await open({
      runner,
      reads: ({ stepId }) => stepId === 'plan',
      worktrees: [
        { repo: 'acme/app', base: 'origin/main', manager: app },
        { repo: 'acme/web', base: 'origin/main', manager: web },
      ],
    });
    await tickUntil(driver, 60);
    assert.deepStrictEqual(tries, [0, 30]);
    assert.deepStrictEqual(ran(), ['plan']);
    assert.equal(laneOf()?.kind, 'brewing');
  });

  for (const [what, reason] of [
    [
      'git cannot connect to GitHub',
      noAccess(
        "Failed to connect to github.com port 443 after 21033 ms: Couldn't connect to server",
      ),
    ],
    ['git times out', fetchFailed(gitTimedOut)],
    ['git is answered a server error', noAccess('The requested URL returned error: 502')],
    [
      'ssh cannot resolve the host',
      fetchFailed(
        'ssh: Could not resolve hostname github.com: Temporary failure in name resolution',
      ),
    ],
    [
      'ssh cannot connect to GitHub',
      fetchFailed('ssh: connect to host github.com port 22: Connection timed out'),
    ],
  ] as const) {
    it(`waits and tries again when ${what}`, async () => {
      const { tries, worktrees } = worktreesThat(() => (seconds() < 30 ? reason : undefined));
      order();
      const driver = await open({ worktrees });
      await tickUntil(driver, 60);
      assert.deepStrictEqual(tries, [0, 30]);
      assert.equal(laneOf()?.kind, 'brewing');
    });
  }

  for (const [what, reason] of [
    ["gh cannot resolve GitHub's name", noGhHost],
    ['GitHub does not answer gh in time', ghTimedOut],
    ['GitHub answers a server error', refused(502, { message: 'Server Error' }, issue).message],
    [
      'the fetch failed inside a read of the brewer',
      `the house rules could not be read: ${noHost}`,
    ],
  ] as const) {
    it(`waits and tries again when ${what}`, async () => {
      const { runner, tries } = runnerOf(() => (seconds() < 30 ? cannotStart(reason) : running));
      order();
      const driver = await open({ runner, ...worktreesThat(() => undefined) });
      await tickUntil(driver, 60);
      assert.deepStrictEqual(tries, [0, 30]);
      assert.equal(laneOf()?.kind, 'brewing');
    });
  }

  for (const [name, reason] of [
    ['still stops at once when gh has no login', noGhLogin],
    [
      'still stops at once when GitHub refuses a read of the brewer',
      refused(404, { message: 'Not Found' }, issue).message,
    ],
    [
      "still stops at once on GitHub's rate limit while a brewer is prepared",
      new GitHubRateLimited(at(3600)).message,
    ],
    ["still stops at once when claude's own start times out", 'spawn claude ETIMEDOUT'],
  ] as const) {
    it(name, async () => {
      const { runner, tries } = runnerOf(() => cannotStart(reason));
      order();
      const driver = await open({ runner, ...worktreesThat(() => undefined) });
      await tickUntil(driver, 600);
      assert.deepStrictEqual(tries, [0]);
      assert.equal(laneOf()?.kind, 'stuck');
    });
  }

  for (const [name, reason] of [
    [
      'still spends an attempt at once when GitHub refuses the git fetch',
      noAccess('The requested URL returned error: 403'),
    ],
    [
      'still spends an attempt at once when the git fetch has no login',
      fetchFailed(
        "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
      ),
    ],
  ] as const) {
    it(name, async () => {
      const { tries, worktrees } = worktreesThat(() => reason);
      order();
      const driver = await open({ worktrees });
      await tickUntil(driver, 0);
      assert.deepStrictEqual(tries, [0, 0]);
      const lane = laneOf();
      assert.ok(lane?.kind === 'stuck');
      assert.equal(lane.reason.kind, 'attempts_exhausted');
    });
  }

  it('still resumes a cut-off session after a try that could not reach GitHub', async () => {
    const [cutOff, next] = [
      '0f8fad5b-d9cb-469f-a165-708677289500',
      '0f8fad5b-d9cb-469f-a165-708677289501',
    ];
    const worktrees = () => worktreesThat(() => undefined).worktrees;
    order();
    // A serve that started plan#1 and stopped: the next one loses it.
    const earlier = await open({ worktrees: worktrees(), sessionId: () => cutOff });
    await earlier.tick();
    earlier.close();
    const { runner, tries } = runnerOf(({ attempt }) =>
      attempt === 2 ? cannotStart(noGh) : running,
    );
    const driver = await open({ runner, worktrees: worktrees(), sessionId: () => next });
    await tickUntil(driver, 60);
    assert.deepStrictEqual(tries, [0, 30]);
    const sessions = events().flatMap((e) =>
      e.type === 'step.started' ? [[e.attempt, e.session?.resumes, e.session?.worktree]] : [],
    );
    const folder = join('work', 'acme.app', 'attempts', 'b1', 'plan', '1');
    assert.deepStrictEqual(sessions, [
      [1, undefined, folder],
      [2, cutOff, folder],
      [3, cutOff, folder],
    ]);
  });

  it('keeps the wait when an attempt started before the outage ends well', async () => {
    let finish = (): void => {};
    // Its attempts run until `finish` ends the latest one as done.
    const runner: BrewerRunner = {
      start: () => ({
        ended: new Promise<AttemptEnd>((resolve) => {
          finish = () => resolve({ ending: succeeded });
        }),
        stop: () => {},
      }),
      progress: () => ({ lastProgressAt: t0, turnsWithoutProgress: 0 }),
    };
    const { tries, worktrees } = worktreesThat(({ stepId }) =>
      stepId === 'security' ? noHost : undefined,
    );
    order('b1', 'flight');
    const driver = await open({ runner, worktrees });
    await tickAt(driver, 0);
    // correctness got its worktree and runs; security's did not reach GitHub.
    assert.deepStrictEqual(tries, [0, 0]);
    finish();
    await tickAt(driver, 10, 20);
    const done = events().flatMap((e) =>
      e.type === 'step.finished' && e.outcome.kind === 'succeeded' ? [e.stepId] : [],
    );
    assert.deepStrictEqual(done, ['correctness']);
    assert.deepStrictEqual(tries, [0, 0]);
    await tickAt(driver, 30);
    assert.deepStrictEqual(tries, [0, 0, 30]);
  });

  it('starts at the short wait again after a try that worked', async () => {
    const implemented: number[] = [];
    const { runner } = runnerOf(({ stepId }) => (stepId === 'plan' ? behave.succeed() : running));
    const { worktrees } = worktreesThat(({ stepId }) => {
      if (stepId === 'plan') return seconds() <= 90 ? noHost : undefined;
      implemented.push(seconds());
      return seconds() <= 240 ? noHost : undefined;
    });
    order();
    const driver = await open({ runner, worktrees });
    await tickUntil(driver, 300);
    assert.deepStrictEqual(implemented, [210, 240, 300]);
    assert.equal(laneOf()?.kind, 'brewing');
  });

  it('waits longer still after a try that a pause stopped, continued before the driver looked again', async () => {
    const notices: DriverNotice[] = [];
    const { runner, tries } = runnerOf(() => (seconds() === 30 ? running : cannotStart(noGh)));
    // A person continues the batch while the driver stops its try.
    const continuing: BrewerRunner = {
      ...runner,
      start: (attempt) => {
        const run = runner.start(attempt);
        const stop = (): void => {
          run.stop();
          accept(continueCommand(1));
        };
        return { ended: run.ended, stop };
      },
    };
    order();
    const report = (notice: DriverNotice) => notices.push(notice);
    const worktrees = worktreesThat(() => undefined).worktrees;
    const driver = await open({ runner: continuing, worktrees, report });
    await tickUntil(driver, 30);
    now = at(40);
    accept(pauseCommand(1, { stopAt: { at: at(40), zone: 'UTC' } }));
    await tickAt(driver, 60);
    const cancelled = events().flatMap((e) =>
      e.type === 'step.finished' && e.outcome.kind === 'cancelled' ? [e.attempt] : [],
    );
    assert.deepStrictEqual(cancelled, [2]);
    assert.deepStrictEqual(tries, [0, 30, 60]);
    assert.deepStrictEqual(
      notices.flatMap((notice) => (notice.kind === 'waiting_for_github' ? [notice.waitMs] : [])),
      [30_000, 60_000],
    );
  });

  it('goes on with the other batches while one waits for GitHub', async () => {
    const tried: number[] = [];
    const { runner } = runnerOf();
    const { worktrees } = worktreesThat(({ batchId }) => {
      if (batchId !== 'b1') return undefined;
      tried.push(seconds());
      return noHost;
    });
    order('b1');
    const driver = await open({ runner, worktrees });
    await tickUntil(driver, 0);
    order('b2');
    now = at(5);
    await driver.tick();
    assert.deepStrictEqual(
      runner.started.map(({ ref }) => ref.batchId),
      ['b2'],
    );
    assert.deepStrictEqual(tried, [0]);
  });

  it('gives the only check slot to another batch while the check before it waits for GitHub', async () => {
    const { runner } = runnerOf();
    const { worktrees } = worktreesThat(({ batchId }) => (batchId === 'b1' ? noHost : undefined));
    order('b1', 'sooner');
    order('b2', 'later');
    const driver = await open({ runner, worktrees, checkConcurrency: 1 });
    await tickUntil(driver, 0);
    assert.deepStrictEqual(
      runner.started.map(({ ref }) => ref.batchId),
      ['b2'],
    );
  });

  it("counts the deadline from the wait's end when a freed slot takes the batch again during its wait", async () => {
    const { runner, ran } = runnerOf();
    const { worktrees } = worktreesThat(() => (seconds() <= 930 ? noHost : undefined));
    order('b1', 'quick');
    // Another open order, which holds the only slot once b1 gave its own up.
    accept({ kind: 'order', batchId: 'b2', order: { issue: 2 } });
    const driver = await open({ runner, worktrees, openOrders: 1 });
    // The try at 930 s starts a wait of ten minutes, longer than the step's deadline of five.
    await tickAt(driver, ...tryTimes.slice(0, 6));
    // Between two ticks, so the driver sees no pause and its wait goes on.
    now = at(940);
    accept(pauseCommand(1));
    accept(continueCommand(1));
    await tickAt(driver, 960);
    now = at(970);
    accept({ kind: 'cancel', batchId: 'b2', by: 'ada', via: 'terminal' });
    // The freed slot takes b1 again at 990 s; 1320 s is more than five minutes on, inside the wait.
    await tickAt(driver, 990, 1320);
    assert.equal(laneOf()?.kind, 'brewing');
    await tickAt(driver, 1530);
    assert.deepStrictEqual(ran(), ['plan']);
  });

  it('stops trying once its batch is cancelled during a wait', async () => {
    const { tries, worktrees } = worktreesThat(() => noHost);
    order();
    const driver = await open({ worktrees });
    await tickUntil(driver, 0);
    accept({ kind: 'cancel', batchId: 'b1', by: 'ada', via: 'terminal' });
    await tickUntil(driver, 600);
    assert.deepStrictEqual(tries, [0]);
    assert.equal(laneOf()?.kind, 'cancelled');
    assert.deepStrictEqual(store.currentLeases(now), []);
  });

  it('marks the batch after an hour of network failures and goes on trying, never Stuck', async () => {
    const { tries, worktrees } = worktreesThat(() => noHost);
    order();
    const driver = await open({ worktrees });
    // 2400 s and 3540 s fall inside a wait: a tick with no try must not start the hour again.
    await tickAt(driver, ...tryTimes, 2400, 2730, 3330, 3540);
    assert.deepStrictEqual(marks(), []);
    await tickAt(driver, 3930);
    assert.deepStrictEqual(marks(), ['batch.failing']);
    const mark = intake.state().batches.get('b1')?.failing;
    assert.equal(mark?.since, t0.toISOString());
    assert.match(mark?.summary ?? '', /Could not resolve host/);
    // Into the third hour, a try every 10 minutes.
    await tickAt(driver, 4530, 5130, 5730, 6330, 6930, 7530);
    assert.deepStrictEqual(tries, [
      ...tryTimes,
      ...[2730, 3330, 3930, 4530, 5130, 5730, 6330, 6930, 7530],
    ]);
    assert.deepStrictEqual(marks(), ['batch.failing']);
    assert.equal(laneOf()?.kind, 'brewing');
    assert.equal(stuckEvents(), 0);
  });

  it("marks the batch when only the brewer's preparation keeps failing to reach GitHub", async () => {
    // Each try makes its worktree: that alone is no try that worked.
    const { runner } = runnerOf(() => cannotStart(noGh));
    order();
    const driver = await open({ runner, ...worktreesThat(() => undefined) });
    await tickAt(driver, ...tryTimes, 2730, 3330, 3540);
    assert.deepStrictEqual(marks(), []);
    await tickAt(driver, 3930);
    assert.deepStrictEqual(marks(), ['batch.failing']);
    assert.equal(laneOf()?.kind, 'brewing');
    assert.equal(stuckEvents(), 0);
  });

  it('waits again when a read before its next start cannot reach GitHub, and is never Stuck for it', async () => {
    const reads: number[] = [];
    // GitHub answers the first read alone: the fetch of the worktree after it fails first.
    const orderCheck = async (): Promise<undefined> => {
      reads.push(seconds());
      if (reads.length > 1) throw new Error(noGhHost);
      return undefined;
    };
    const { tries, worktrees } = worktreesThat(() => noHost);
    // A claimed order, whose issue is read before each start.
    accept({ kind: 'order', batchId: 'app-7', order: { issue: 7, repo: 'acme/app' } });
    accept({
      kind: 'route',
      batchId: 'app-7',
      recipe: 'quick',
      reason: 'label',
      source: 'label',
    });
    const driver = await open({ worktrees, orderCheck });
    await tickUntil(driver, 210);
    assert.deepStrictEqual(reads, [0, 30, 90, 210]);
    await tickAt(driver, ...tryTimes.slice(4), 2730, 3330, 3930);
    assert.deepStrictEqual(tries, [0]);
    assert.deepStrictEqual(marks(), ['batch.failing']);
    assert.equal(laneOf('app-7')?.kind, 'brewing');
    assert.equal(stuckEvents(), 0);
  });

  it('starts at the short wait again once it gets back a batch another driver took over', async () => {
    const { tries, worktrees } = worktreesThat(() => noHost);
    order();
    const driver = await open({ worktrees });
    await tickUntil(driver, 90);
    now = at(100);
    const handover = { batchId: 'b1', owner: 'brew-2', by: 'ada', via: 'terminal' } as const;
    const taken = takeOver(intake, { ...handover, now, leaseMs: 5 * 60_000 });
    assert.equal(taken.kind, 'accepted', JSON.stringify(taken));
    // The other driver never ticks, so its lease has run out 400 seconds in.
    await tickAt(driver, 120, 390, 420, 450);
    assert.deepStrictEqual(tries, [0, 30, 90, 420, 450]);
  });

  it('reports each wait for GitHub, with how long it is and why', async () => {
    const notices: DriverNotice[] = [];
    const { worktrees } = worktreesThat(() => noHost);
    order();
    const driver = await open({ worktrees, report: (notice) => notices.push(notice) });
    await tickUntil(driver, 210);
    const said = notices.flatMap((notice) =>
      notice.kind === 'waiting_for_github' ? [notice] : [],
    );
    assert.deepStrictEqual(
      said.map(({ batchId, waitMs }) => [batchId, waitMs]),
      [
        ['b1', 30_000],
        ['b1', 60_000],
        ['b1', 120_000],
        ['b1', 240_000],
      ],
    );
    for (const { reason } of said) assert.match(reason, /Could not resolve host: github\.com/);
  });

  it('words the reason of a reported wait without what git said before why', async () => {
    const notices: DriverNotice[] = [];
    const { worktrees } = worktreesThat(() => noHost);
    order();
    const driver = await open({ worktrees, report: (notice) => notices.push(notice) });
    await tickUntil(driver, 0);
    assert.deepStrictEqual(
      notices.flatMap((notice) => (notice.kind === 'waiting_for_github' ? [notice.reason] : [])),
      ['GitHub cannot be reached: Could not resolve host: github.com'],
    );
  });

  it('clears the mark with the first try that works', async () => {
    let down = true;
    // The try that works ends too, so nothing of it is left to fail.
    const { runner, ran } = runnerOf(({ stepId }) =>
      stepId === 'plan' ? behave.succeed() : running,
    );
    const { worktrees } = worktreesThat(() => (down ? noHost : undefined));
    order();
    const driver = await open({ runner, worktrees });
    await tickAt(driver, ...tryTimes, 2730, 3330, 3930);
    assert.deepStrictEqual(marks(), ['batch.failing']);
    down = false;
    await tickAt(driver, 4530, 4560, 4590);
    assert.deepStrictEqual(ran(), ['plan', 'implement']);
    assert.deepStrictEqual(marks(), ['batch.failing', 'batch.recovered']);
    assert.equal(intake.state().batches.get('b1')?.failing, undefined);
  });

  for (const [what, said, firstFailed] of [
    ['cannot reach GitHub while its batch does not wait', noGhHost, 1],
    ['fails for another reason while its batch waits', 'boom', 2],
  ] as const) {
    it(`reads again at the next tick when a read before a start ${what}`, async () => {
      const reads: number[] = [];
      const orderCheck = async (): Promise<undefined> => {
        reads.push(seconds());
        if (reads.length >= firstFailed) throw new Error(said);
        return undefined;
      };
      // A claimed order, whose issue is read before each start.
      accept({ kind: 'order', batchId: 'app-7', order: { issue: 7, repo: 'acme/app' } });
      accept({ kind: 'route', batchId: 'app-7', recipe: 'pint', reason: 'label', source: 'label' });
      const driver = await open({ ...worktreesThat(() => noHost), orderCheck });
      await tickUntil(driver, 90);
      assert.deepStrictEqual(reads, [0, 30, 60, 90]);
    });
  }

  it('reports one wait when two children of a group cannot reach GitHub side by side', async () => {
    const notices: DriverNotice[] = [];
    const { runner, tries } = runnerOf(() => cannotStart(noGh));
    order('b1', 'flight');
    const report = (notice: DriverNotice) => notices.push(notice);
    const driver = await open({ runner, ...worktreesThat(() => undefined), report });
    await tickAt(driver, 0);
    assert.deepStrictEqual(tries, [0, 0]);
    assert.equal(notices.filter(({ kind }) => kind === 'waiting_for_github').length, 1);
  });
});
