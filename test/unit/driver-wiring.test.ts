// The driver wiring `foedrum serve`, `brew`, `apply-effects` and `resume` share, called directly on serve's fixture: its store, state branch, worktrees and GitHub come
// through the shell, and each option it is given reaches the driver, so dropping one fails a test.
// No process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import {
  closeOpened,
  learningDestinations,
  type Opened,
  tick,
  type WiringOptions,
  wireDriver,
} from '../../src/cli/driver-wiring.ts';
import type { ServeShell } from '../../src/cli/serve.ts';
import type { ServeSetup } from '../../src/cli/serve-config.ts';
import type { Doing, Driver, DriverActions, DriverNotice } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import type { LearningWorktree } from '../../src/engine/learning-pull-requests.ts';
import { withLearning } from '../../src/engine/rack.ts';
import { StateBranchStopError } from '../../src/engine/state-branch.ts';
import type { RepositorySetup } from '../../src/schemas/brewery-config.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { lateIdAgent } from '../helpers/late-id-agent.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

describe('wireDriver', () => {
  const f = serveFixture();

  /** Wires serve's fixture; each option is the Cellar's unless the test gives its own. */
  const wire = async (
    options: Partial<WiringOptions> = {},
    shell: Parameters<typeof f.shell>[0] = {},
  ) => {
    const opened: Opened = { lock: f.lock };
    const reported: DriverNotice[] = [];
    const wired = await wireDriver(f.setup, f.shell(shell), opened, {
      takes: () => true,
      say: () => {},
      report: (notice) => reported.push(notice),
      ...options,
    });
    return { wired, opened, reported };
  };

  it('opens the store, the state branch and the repository worktrees through the shell, and notes them in opened', async () => {
    const { wired, opened } = await wire();
    assert.deepStrictEqual(f.calls.slice(0, 3), [
      'store true',
      'state branch',
      `worktrees acme/web ${f.setup.repositories[0]?.base}`,
    ]);
    assert.equal(wired.store, f.store);
    assert.equal(opened.store, f.store);
    assert.equal(opened.driver, wired.driver);
    assert.equal(opened.closed, undefined);
    assert.deepStrictEqual(
      wired.pushes.map(({ repo, base }) => ({ repo, base })),
      [{ repo: 'acme/web', base: 'main' }],
    );
  });

  it("reads gh's login through the shell's gh, for the claimant", async () => {
    const { wired } = await wire();
    assert.deepStrictEqual(wired.claimant, { brewery: 'Acme/Brewery', login: 'ann' });
  });

  it("passes the abort signal of a read of a repository's base on to the push's baseTip", async () => {
    const read: [string, AbortSignal | undefined][] = [];
    const baseTip = async (base: string, signal?: AbortSignal): Promise<string> => {
      read.push([base, signal]);
      return 'a'.repeat(40);
    };
    const { wired } = await wire({}, { push: () => fakeBranchPush({ baseTip }) });
    const { signal } = new AbortController();
    assert.equal(await wired.baseOf('acme/web', signal), 'a'.repeat(40));
    assert.equal(read.length, 1);
    assert.equal(read[0]?.[0], 'main');
    assert.strictEqual(read[0]?.[1], signal);
  });

  it('tells starting the store before the state branch starts, and its result once it has', async () => {
    await wire({
      starting: (store) => {
        f.calls.push(`starting ${store === f.store}`);
        return ({ decision }) => f.calls.push(`started ${decision}`);
      },
    });
    assert.deepStrictEqual(f.calls.slice(0, 4), [
      'store true',
      'starting true',
      'state branch',
      'started ready',
    ]);
  });

  it('notes the store in opened when a later step throws, so closeOpened lets go of what is there', async () => {
    const offline = () => Promise.reject(new Error('offline'));
    const opened: Opened = { lock: f.lock };
    await assert.rejects(
      wireDriver(f.setup, f.shell({ gh: offline }), opened, {
        takes: () => true,
        say: () => {},
        report: () => {},
      }),
      /offline/,
    );
    assert.equal(opened.store, f.store);
    assert.equal(opened.driver, undefined);
    closeOpened(opened);
    assert.equal(opened.closed, true);
    assert.equal(f.lock.held, false);
    assert.equal(f.closed, 1);
  });

  describe('the options reach the driver', () => {
    const started = () => f.types().includes('step.started');

    it('takes: a batch no driver holds is driven when it says so', async () => {
      const { wired } = await wire({ takes: () => true });
      await wired.driver.tick();
      assert.ok(started(), f.types().join(', '));
    });

    it('takes: a batch it does not take is left', async () => {
      const { wired } = await wire({ takes: () => false });
      await wired.driver.tick();
      assert.ok(!started(), f.types().join(', '));
    });

    it('holds: a batch it does not hold is left, though it takes it', async () => {
      const { wired } = await wire({ takes: () => true, holds: () => false });
      await wired.driver.tick();
      assert.ok(!started(), f.types().join(', '));
    });

    // A batch its owner held before this start, as an earlier run of the same driver left it.
    const heldBefore = () =>
      f.store.withTransaction((tx) =>
        tx.putBatchLease({
          batchId: '12-1',
          owner: f.lock.owner,
          expiresAt: new Date(t0.getTime() + 60_000),
        }),
      );

    it('drivesOn: it holds the batches its owner held at its start that it says it drives on', async () => {
      heldBefore();
      const driven = await wire({ takes: () => false, drivesOn: (batchId) => batchId === '12-1' });
      assert.deepStrictEqual(driven.wired.driver.held(), ['12-1']);
    });

    it('drivesOn: it leaves the batches its owner held that it does not drive on', async () => {
      heldBefore();
      const left = await wire({ takes: () => false, drivesOn: () => false });
      assert.deepStrictEqual(left.wired.driver.held(), []);
    });

    it("agent: the setup's agent is the one a brewer attempt records in its session", async () => {
      const opened: Opened = { lock: f.lock };
      const wired = await wireDriver({ ...f.setup, agent: 'claude_api' }, f.shell(), opened, {
        takes: () => true,
        say: () => {},
        report: () => {},
      });
      await wired.driver.tick();
      const [step] = f.store
        .eventsAfter(0)
        .flatMap(({ event }) => (event.type === 'step.started' ? [event] : []));
      assert.equal(step?.session?.agent, 'claude_api');
    });

    /** The session on the first step.started of a wired driver's tick. */
    const startedSession = async (options: Partial<WiringOptions>) => {
      const { wired } = await wire(options);
      await wired.driver.tick();
      const [step] = f.store
        .eventsAfter(0)
        .flatMap(({ event }) => (event.type === 'step.started' ? [event] : []));
      assert.ok(step?.session, f.types().join(', '));
      return step.session;
    };

    it("agent: claude's session starts with an id claude takes when none is given", async () => {
      const { id } = await startedSession({});
      assert.ok(id !== undefined && claudeAgent.takesSessionId(id), String(id));
    });

    it('agent: a session starts with no id when the agent given picks its own', async () => {
      const session = await startedSession({ agent: lateIdAgent().agent });
      assert.strictEqual(session.id, undefined);
    });

    it('live: a running attempt stays with the runner that started it, which still reports it', async () => {
      let setup = f.setup;
      const progress = { lastProgressAt: t0, turnsWithoutProgress: 0 };
      // A runner for each setup, which reports only the attempts it started, as claude's does.
      const runner = () => fakeBrewerRunner(() => behave.hang(progress));
      const { wired } = await wire({ live: () => setup }, { runner });
      await wired.driver.tick();
      const ref = { batchId: '12-1', stepId: 'brew', attempt: 1 };
      assert.deepStrictEqual(wired.driver.progress(ref), progress);
      setup = { ...f.setup };
      await wired.driver.tick();
      assert.deepStrictEqual(wired.driver.progress(ref), progress);
    });

    it('report: a notice of the driver goes to it', async () => {
      const failing: Partial<ServeShell> = {
        stateBranch: () => ({
          start: async () => ({ decision: 'ready' }),
          flush: () => Promise.reject(new Error('the push failed')),
        }),
      };
      const { wired, reported } = await wire({}, failing);
      await wired.driver.tick();
      assert.ok(
        reported.some((notice) => notice.kind === 'flush_failed'),
        reported.map(({ kind }) => kind).join(', '),
      );
    });

    it('learning: the shell is asked for the Brewery clone and for each target repository clone, once', async () => {
      const asked: string[] = [];
      const clone = (name: string) => {
        asked.push(name);
        return {
          worktree: {
            open: async () => '/work',
            write: async () => {},
            read: async () => undefined,
            commit: async () => 'c',
          },
          push: fakeBranchPush(),
        };
      };
      await wire(
        {},
        {
          learning: {
            brewery: () => ({ ...clone('brewery'), base: 'main' }),
            repository: ({ repo }) => clone(repo),
          },
        },
      );
      assert.deepStrictEqual(asked.sort(), ['acme/web', 'brewery']);
    });

    it('doing: what the driver is about to spend time on goes to it', async () => {
      const doings: Doing[] = [];
      const { wired } = await wire({ doing: (what) => doings.push(what) });
      await wired.driver.tick();
      await wired.driver.applyEffects();
      assert.ok(
        doings.some(({ kind }) => kind === 'effect'),
        doings.map(({ kind }) => kind).join(', '),
      );
    });
  });

  describe('the driver it makes ticks and then reads the repositories visibilities again (ADR 0300)', () => {
    it('reads again the repository whose visibility was not read, with the shell GitHub', async () => {
      // A 200 that is no repository: unknown, so every tick reads it again.
      const api = fakeGitHubApi({
        login: 'ann',
        issues: {},
        instead: (method, url) =>
          method === 'GET' && url.pathname === '/repos/acme/web'
            ? { status: 200, body: {} }
            : undefined,
      });
      const { wired } = await wire({}, { fetch: api.fetch });
      const reads = () =>
        api.requests.filter((request) => request === 'GET /repos/acme/web').length;
      const before = reads();
      assert.equal(before, 1);
      await wired.driver.tick();
      assert.equal(reads(), 2);
    });
  });
});

// The writeLearnings action's destinations: the Brewery and each target repository, each with the
// push of its own clone, which carries git's credentials. A push of one clone given to another
// repository would push its commit with that clone's credentials, so each is checked by identity.
describe('learningDestinations', () => {
  const f = serveFixture();

  const worktreeOf = (): LearningWorktree => ({
    open: async () => '/work',
    write: async () => {},
    read: async () => undefined,
    commit: async () => 'c'.repeat(40),
  });
  const cloneOf = () => ({ worktree: worktreeOf(), push: fakeBranchPush() });

  /** A shell whose learning clones are recorded as they are asked for, one made for each ask. */
  const shellOf = (afterRules?: RepositorySetup) => {
    const web = f.setup.repositories[0] ?? assert.fail('the setup holds no repository');
    const api = {
      ...web,
      repo: 'acme/api',
      base: 'origin/dev',
      ...(afterRules === undefined ? {} : { afterRules }),
    };
    const setup: ServeSetup = { ...f.setup, repositories: [web, api] };
    const asked: string[] = [];
    const made = new Map<string, ReturnType<typeof cloneOf>>();
    const clone = (name: string) => {
      asked.push(name);
      const each = cloneOf();
      made.set(name, each);
      return each;
    };
    const shell = f.shell({
      learning: {
        brewery: () => ({ ...clone('brewery'), base: 'trunk' }),
        repository: ({ repo }) => clone(repo),
      },
    });
    return { setup, shell, asked, made };
  };

  it('gives the Brewery its own clone and push, named by the Brewery, at the base the shell says', () => {
    const { setup, shell, made } = shellOf();
    const wired = learningDestinations(setup, shell) ?? assert.fail('no destinations');
    const brewery = made.get('brewery') ?? assert.fail('the Brewery clone was not asked for');
    assert.equal(wired.brewery.repo, 'Acme/Brewery');
    assert.equal(wired.brewery.base, 'trunk');
    assert.equal(wired.brewery.worktree, brewery.worktree);
    assert.equal(wired.brewery.push, brewery.push);
  });

  it('gives each target repository the clone and push of its own, at the base its worktrees start from', () => {
    const { setup, shell, made } = shellOf();
    const wired = learningDestinations(setup, shell) ?? assert.fail('no destinations');
    assert.deepStrictEqual(
      wired.repositories.map(({ repo, base }) => ({ repo, base })),
      [
        { repo: 'acme/web', base: 'main' },
        { repo: 'acme/api', base: 'dev' },
      ],
    );
    for (const destination of wired.repositories) {
      const own = made.get(destination.repo) ?? assert.fail(`${destination.repo} has no clone`);
      assert.equal(destination.worktree, own.worktree, destination.repo);
      assert.equal(destination.push, own.push, destination.repo);
    }
  });

  it('never gives one destination the push of another', () => {
    const { setup, shell } = shellOf();
    const wired = learningDestinations(setup, shell) ?? assert.fail('no destinations');
    const all = [wired.brewery, ...wired.repositories];
    assert.equal(new Set(all.map(({ push }) => push)).size, 3);
    assert.equal(new Set(all.map(({ worktree }) => worktree)).size, 3);
  });

  it('gives a repository the afterRules of its configuration, and one without none', () => {
    const afterRules: RepositorySetup = { command: 'npm run rules:write', timeout: '5m' };
    const { setup, shell } = shellOf(afterRules);
    const wired = learningDestinations(setup, shell) ?? assert.fail('no destinations');
    const [web, api] = wired.repositories;
    assert.equal(web?.afterRules, undefined);
    assert.deepStrictEqual(api?.afterRules, afterRules);
    assert.equal(wired.brewery.afterRules, undefined);
  });

  it("gives a repository the setup of its configuration, which its attempts' worktrees run too", () => {
    const { setup, shell } = shellOf();
    const installs: RepositorySetup = { command: 'npm ci', timeout: '5m' };
    const [web, api] = setup.repositories;
    assert.ok(web !== undefined && api !== undefined);
    const wired =
      learningDestinations({ ...setup, repositories: [web, { ...api, setup: installs }] }, shell) ??
      assert.fail('no destinations');
    assert.deepStrictEqual(
      wired.repositories.map((each) => each.setup),
      [web.setup, installs],
    );
  });

  it('has no destinations where the shell has no learning clones', () => {
    assert.equal(learningDestinations(f.setup, f.shell()), undefined);
  });
});

// The write step's attempts go to the learning action and the effects it called for to its target;
// the openPullRequest and rack actions keep theirs.
describe('withLearning', () => {
  const recipes = fakeRecipes({
    repitch: fakeRecipe({
      steps: ['write'],
      actions: { write: 'writeLearnings' },
      pullRequests: [],
    }),
    ale: fakeRecipe({ steps: ['open'], actions: { open: 'openPullRequest' }, pullRequests: [] }),
  });
  const fake = (name: string) => {
    const applied: string[] = [];
    const found: string[] = [];
    const actions: DriverActions = {
      due: (_state, ref) =>
        ['commit', 'push', 'pull_request'].map((stage) => ({
          ...ref,
          effect: `${stage}:acme/web`,
        })),
      target: {
        find: async (key) => {
          found.push(key);
          return undefined;
        },
        apply: async (key) => {
          applied.push(key);
          return name;
        },
      },
      ending: () => ({ kind: 'succeeded', output: name }),
    };
    return { actions, applied, found };
  };
  const ordered = (batchId: string, issue: number, recipe: string): Event[] => [
    eventBuilders['batch.ordered']({
      batchId,
      order: { issue },
      routeBy: '2026-12-31T00:00:00.000Z',
    }),
    recipeChosenBy.label({ batchId, recipe, reason: 'l' }),
  ];
  const attemptOf = (batchId: string, stepId: string): Event[] => [
    eventBuilders['step.scheduled']({
      batchId,
      stepId,
      attempt: 1,
      deadlineAt: '2026-11-12T13:00:00.000Z',
    }),
    eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', batchId, stepId, attempt: 1 }),
  ];
  const state = fold([
    ...ordered('1-1', 1, 'repitch'),
    ...attemptOf('1-1', 'write'),
    ...ordered('2-1', 2, 'ale'),
    ...attemptOf('2-1', 'open'),
  ]);
  const write = { batchId: '1-1', stepId: 'write', attempt: 1 };
  const open = { batchId: '2-1', stepId: 'open', attempt: 1 };

  it('sends the attempt of a writeLearnings step to the learning action, for its effects and its ending', () => {
    const learning = fake('learning');
    const others = fake('others');
    const actions = withLearning(recipes, learning.actions, others.actions);
    assert.deepStrictEqual(
      actions.due(state, write).map(({ effect }) => effect),
      ['commit:acme/web', 'push:acme/web', 'pull_request:acme/web'],
    );
    assert.deepStrictEqual(actions.ending(state, write), { kind: 'succeeded', output: 'learning' });
  });

  it('sends the attempt of any other step to the actions it had before', () => {
    const actions = withLearning(recipes, fake('learning').actions, fake('others').actions);
    assert.deepStrictEqual(actions.ending(state, open), { kind: 'succeeded', output: 'others' });
    assert.equal(actions.due(state, open).length, 3);
  });

  it('applies and finds the effects the learning action called for by its target', async () => {
    const learning = fake('learning');
    const others = fake('others');
    const actions = withLearning(recipes, learning.actions, others.actions);
    const keys = actions.due(state, write).map((key) => effectKey.encode(key));
    for (const key of keys) {
      assert.equal(await actions.target.find(key), undefined);
      assert.equal(await actions.target.apply(key), 'learning', key);
    }
    assert.deepStrictEqual(learning.applied, keys);
    assert.deepStrictEqual(learning.found, keys);
    assert.deepStrictEqual([others.applied, others.found], [[], []]);
  });

  it('keeps the effects of the other actions with their target, a push of the pull request step among them', async () => {
    const learning = fake('learning');
    const others = fake('others');
    const actions = withLearning(recipes, learning.actions, others.actions);
    // The write step's keys are asked for first, as the driver does for each attempt.
    actions.due(state, write);
    const pushed = effectKey.encode({ batchId: '2-1', effect: 'push' });
    const archived = effectKey.encode({ batchId: '3-1', effect: 'rack.archive' });
    assert.equal(await actions.target.apply(pushed), 'others');
    assert.equal(await actions.target.apply(archived), 'others');
    assert.deepStrictEqual(others.applied, [pushed, archived]);
    assert.deepStrictEqual(learning.applied, []);
  });
});

describe('tick', () => {
  const driverOf = (run: () => Promise<void>): Pick<Driver, 'tick'> => ({ tick: run });

  it('ticks the driver once, and reports nothing when it succeeds', async () => {
    const reported: DriverNotice[] = [];
    let ticks = 0;
    await tick(
      driverOf(async () => {
        ticks++;
      }),
      (notice) => reported.push(notice),
    );
    assert.equal(ticks, 1);
    assert.deepStrictEqual(reported, []);
  });

  it('reports a tick that fails, and does not throw it', async () => {
    const reported: DriverNotice[] = [];
    const error = new Error('GitHub went away');
    await tick(
      driverOf(() => Promise.reject(error)),
      (notice) => reported.push(notice),
    );
    assert.deepStrictEqual(reported, [{ kind: 'tick_failed', error }]);
  });

  it('throws the stop of the engine instead of reporting it', async () => {
    const reported: DriverNotice[] = [];
    const stop = new StateBranchStopError('another engine pushed the state branch');
    await assert.rejects(
      tick(
        driverOf(() => Promise.reject(stop)),
        (notice) => reported.push(notice),
      ),
      (thrown) => thrown === stop,
    );
    assert.deepStrictEqual(reported, []);
  });
});

describe('closeOpened', () => {
  const f = serveFixture();

  it('lets the lock go and closes the store when no driver was made', () => {
    const opened: Opened = { lock: f.lock, store: f.store };
    closeOpened(opened);
    assert.equal(opened.closed, true);
    assert.equal(f.lock.held, false);
    assert.equal(f.closed, 1);
  });

  it('lets the lock go alone when not even the store was opened', () => {
    const opened: Opened = { lock: f.lock };
    closeOpened(opened);
    assert.equal(opened.closed, true);
    assert.equal(f.lock.held, false);
    assert.equal(f.closed, 0);
  });

  it('closes the driver, which lets the lock go, and then the store', async () => {
    const opened: Opened = { lock: f.lock };
    await wireDriver(f.setup, f.shell(), opened, {
      takes: () => true,
      say: () => {},
      report: () => {},
    });
    assert.equal(f.lock.held, true);
    closeOpened(opened);
    assert.equal(opened.closed, true);
    assert.equal(f.lock.held, false);
    assert.equal(f.closed, 1);
  });
});
