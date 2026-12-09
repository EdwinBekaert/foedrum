// The driver wiring `foedrum serve`, `brew`, `apply-effects` and `resume` share, called directly on serve's fixture: its store, state branch, worktrees and GitHub come
// through the shell, and each option it is given reaches the driver, so dropping one fails a test.
// No process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  closeOpened,
  type Opened,
  tick,
  type WiringOptions,
  wireDriver,
} from '../../src/cli/driver-wiring.ts';
import type { ServeShell } from '../../src/cli/serve.ts';
import type { Doing, Driver, DriverNotice } from '../../src/engine/driver.ts';
import { StateBranchStopError } from '../../src/engine/state-branch.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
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
