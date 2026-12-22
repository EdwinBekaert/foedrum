// A driver that cannot reach GitHub while an attempt starts, getting its worktree, merging the base
// or preparing its brewer: it spends no attempt, waits longer before each new try, and marks the
// batch after an hour without ever making it Stuck. An in-memory store, a clock the test moves, fake
// worktrees that fail as git does, and the scripted runner, whose brewers that cannot start settle
// through the real settleAttempt. Design: docs/design/engine/drivers.md.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import type { BaseMerge } from '../../src/engine/base-merge.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { type Driver, type DriverOptions, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { type Behaviour, behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import {
  type FakeWorktreesOptions,
  fakeWorktreeMerge,
  fakeWorktrees,
} from '../helpers/fake-worktrees.ts';

const t0 = new Date('2026-12-22T13:00:00.000Z');
const at = (seconds: number): Date => new Date(t0.getTime() + seconds * 1000);

// How git words a fetch that does not reach GitHub, and one that GitHub refuses.
const url = 'https://github.com/acme/app/';
const fetchFailed = (said: string): string => `git fetch failed: ${said}`;
const noAccess = (why: string): string => fetchFailed(`fatal: unable to access '${url}': ${why}`);
const noHost = noAccess('Could not resolve host: github.com');
// How the GitHub client words the same, through gh.
const issue = 'GET /repos/acme/app/issues/1';
const ghSaid = (what: string, said: string): string =>
  `gh could not ask GitHub for ${what}: ${said}`;
const noGh = ghSaid(issue, 'error connecting to api.github.com');

/** The waits between tries while GitHub stays unreachable: 30 s, doubling to 10 minutes. */
const tryTimes = [0, 30, 90, 210, 450, 930, 1530, 2130];

/** A brewer whose preparation threw `reason`, which the real runners end it with. */
const cannotStart = (reason: string): Behaviour => ({
  kind: 'settle',
  facts: {
    exit: { kind: 'unstartable', reason },
    outDoc: undefined,
    denials: 0,
    deniedTools: [],
    turns: 0,
  },
});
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
  // Its green check merges the base first.
  nip: fakeRecipe({ steps: ['implement', 'green'], merges: ['green'] }),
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
    assert.equal(laneOf()?.kind, 'brewing');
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
    ['git times out', fetchFailed('git timed out after 300000 ms')],
    ['git is answered a server error', noAccess('The requested URL returned error: 502')],
    [
      'ssh cannot resolve the host',
      fetchFailed(
        'ssh: Could not resolve hostname github.com: Temporary failure in name resolution',
      ),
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
    [
      "gh cannot resolve GitHub's name",
      ghSaid(
        'POST graphql',
        'Post "https://api.github.com/graphql": dial tcp: lookup api.github.com: no such host',
      ),
    ],
    [
      'GitHub does not answer gh in time',
      `GitHub did not answer within 30000 ms, tried twice: ${issue}`,
    ],
    ['GitHub answers a server error', `GitHub answered 502 to ${issue}: Server Error`],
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
    [
      'still stops at once when gh has no login',
      ghSaid(
        issue,
        'To get started with GitHub CLI, please run:  gh auth login; run gh auth login --hostname github.com',
      ),
    ],
    [
      'still stops at once when GitHub refuses a read of the brewer',
      `GitHub answered 404 to ${issue}: Not Found`,
    ],
    [
      "still stops at once on GitHub's rate limit while a brewer is prepared",
      "GitHub's rate limit holds requests until 2026-12-22T14:00:00.000Z",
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
    await tickUntil(driver, 59 * 60);
    assert.deepStrictEqual(marks(), []);
    await tickUntil(driver, 70 * 60);
    assert.deepStrictEqual(marks(), ['batch.failing']);
    const mark = intake.state().batches.get('b1')?.failing;
    assert.equal(mark?.since, t0.toISOString());
    assert.match(mark?.summary ?? '', /Could not resolve host/);
    const before = tries.length;
    await tickUntil(driver, 180 * 60);
    // A try every 10 minutes of the 110 since.
    assert.ok(tries.length - before >= 10, `${tries.length - before} tries`);
    assert.deepStrictEqual(marks(), ['batch.failing']);
    assert.equal(laneOf()?.kind, 'brewing');
    assert.equal(stuckEvents(), 0);
  });

  it("marks the batch when only the brewer's preparation keeps failing to reach GitHub", async () => {
    // Each try makes its worktree: that alone is no try that worked.
    const { runner } = runnerOf(() => cannotStart(noGh));
    order();
    const driver = await open({ runner, ...worktreesThat(() => undefined) });
    await tickUntil(driver, 59 * 60);
    assert.deepStrictEqual(marks(), []);
    await tickUntil(driver, 90 * 60);
    assert.deepStrictEqual(marks(), ['batch.failing']);
    assert.equal(laneOf()?.kind, 'brewing');
    assert.equal(stuckEvents(), 0);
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
    await tickUntil(driver, 70 * 60);
    assert.deepStrictEqual(marks(), ['batch.failing']);
    down = false;
    await tickUntil(driver, 81 * 60);
    assert.deepStrictEqual(ran(), ['plan', 'implement']);
    assert.deepStrictEqual(marks(), ['batch.failing', 'batch.recovered']);
    assert.equal(intake.state().batches.get('b1')?.failing, undefined);
  });
});
