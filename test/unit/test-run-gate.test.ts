// What a brewer's own test run does around its tests: waits for a check slot of the
// Brewery's cap and holds one, from the folder and the owner the engine gave its session; goes on
// without a slot, and says so, where it cannot read the Brewery. Real files in a temp directory and
// a clock that only the wait moves; no process starts.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  gateTestRun,
  realTestRunGate,
  TEST_RUN_POLL_MS,
  TEST_RUN_WAIT_MS,
  type TestRunGateDeps,
} from '../../src/cli/test-run-gate.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { lockTestRun, testRunsHeld } from '../../src/engine/test-run-slots.ts';
import { removeTree } from '../../src/platform/remove.ts';
import type { Event } from '../../src/schemas/events.ts';
import { BREWERY_DIR_VAR, TEST_RUN_OWNER_VAR } from '../../src/schemas/runner-env.ts';
import { deepBrewStep } from '../helpers/deep-brew.ts';
import { config } from '../helpers/serve-brewery.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

describe("a brewer's test run gates itself on a check slot (ADR 1788)", () => {
  let brewery: TempDir;
  let workRoot: string;
  let said: string[];
  let sleeps: number[];
  let time: number;
  beforeEach(() => {
    brewery = makeTempDir('test-run-gate');
    workRoot = join(brewery.path, 'work');
    said = [];
    sleeps = [];
    time = Date.UTC(2026, 11, 11, 12);
    mkdirSync(join(brewery.path, '.foedrum'));
    writeFileSync(join(brewery.path, '.foedrum', 'local.jsonc'), JSON.stringify({ workRoot }));
  });
  afterEach(() => removeTree(brewery.path));

  const deps = (wake: () => void = () => {}): TestRunGateDeps => ({
    home: brewery.path,
    say: (line) => said.push(line),
    now: () => new Date(time),
    sleep: async (ms) => {
      sleeps.push(ms);
      time += ms;
      wake();
    },
    waitMs: 3_000,
    pollMs: 1_000,
  });
  /** The Brewery's files and its store, under a cap of one check step. */
  const brewing = (events: Event[]): void => {
    writeFileSync(
      join(brewery.path, 'foedrum.jsonc'),
      config({ checkConcurrency: 1, openOrders: 20 }),
    );
    const writer = openSqliteEventStore(join(brewery.path, '.foedrum', 'index.db'));
    writer.withTransaction((tx) => {
      for (const event of events) tx.append(event);
    });
    writer.close();
  };
  const session = (owner: string) => ({
    [BREWERY_DIR_VAR]: brewery.path,
    [TEST_RUN_OWNER_VAR]: owner,
  });

  it('takes no slot and says nothing outside a brewer session, which holds no owner', async () => {
    brewing(deepBrewStep(91, 'green', true));
    const release = await gateTestRun({ [BREWERY_DIR_VAR]: brewery.path }, deps());
    release();
    assert.deepEqual([said, sleeps, testRunsHeld(workRoot)], [[], [], 0]);
    const other = await gateTestRun({ [TEST_RUN_OWNER_VAR]: 'implement-91-1-1' }, deps());
    other();
    assert.deepEqual([said, sleeps, testRunsHeld(workRoot)], [[], [], 0]);
  });

  it('takes a free slot at once, holds it while the tests run, and frees it after', async () => {
    brewing(deepBrewStep(91, 'green', false));
    const release = await gateTestRun(session('implement-92-1-1'), deps());
    assert.deepEqual([said, sleeps, testRunsHeld(workRoot)], [[], [], 1]);
    release();
    assert.equal(testRunsHeld(workRoot), 0);
  });

  it('waits while another run holds the one slot, and takes it once that run ends', async () => {
    brewing([]);
    const other = lockTestRun(workRoot, { owner: 'gauge-90-1-1' });
    try {
      const release = await gateTestRun(
        session('implement-92-1-1'),
        deps(() => other.release()),
      );
      assert.deepEqual(
        [said, sleeps, testRunsHeld(workRoot)],
        [['test run: waits for a check slot'], [1_000], 1],
      );
      release();
    } finally {
      other.release();
    }
  });

  it('says the wait once, however many looks it makes', async () => {
    brewing(deepBrewStep(91, 'green', true));
    await assert.rejects(gateTestRun(session('implement-92-1-1'), deps()), /waited/);
    assert.deepEqual(said, ['test run: waits for a check slot']);
    assert.equal(sleeps.length, 3);
  });

  it('goes on without a slot, and says so, where a look at the slots throws after the store opened', async () => {
    brewing([]);
    // A file where the folder of the locks belongs: counting the locks fails with ENOTDIR.
    mkdirSync(workRoot, { recursive: true });
    writeFileSync(join(workRoot, 'test-runs'), 'not a folder');
    const release = await gateTestRun(session('implement-92-1-1'), deps());
    release();
    assert.equal(said.length, 1, said.join('\n'));
    assert.match(said[0] ?? '', /^test run: no check slot taken \(.+\)$/);
    assert.deepEqual(sleeps, []);
  });

  it('waits behind a check step that holds the one slot, and gives up at its deadline', async () => {
    brewing(deepBrewStep(91, 'green', true));
    await assert.rejects(
      gateTestRun(session('implement-92-1-1'), deps()),
      /waited for a check slot until 2026-12-11T12:00:03\.000Z/,
    );
    assert.deepEqual([sleeps, testRunsHeld(workRoot)], [[1_000, 1_000, 1_000], 0]);
  });

  it('goes on without a slot, and says so, where the Brewery has no store', async () => {
    writeFileSync(
      join(brewery.path, 'foedrum.jsonc'),
      config({ checkConcurrency: 1, openOrders: 20 }),
    );
    const release = await gateTestRun(session('implement-92-1-1'), deps());
    release();
    assert.equal(said.length, 1, said.join('\n'));
    assert.match(
      said[0] ?? '',
      /^test run: no check slot taken \(the Brewery has no event store at /,
    );
    assert.deepEqual([sleeps, testRunsHeld(workRoot)], [[], 0]);
  });

  it('goes on without a slot, and says so, where the Brewery names no work root', async () => {
    const empty = makeTempDir('test-run-gate-empty');
    try {
      const release = await gateTestRun(
        { [BREWERY_DIR_VAR]: empty.path, [TEST_RUN_OWNER_VAR]: 'implement-92-1-1' },
        deps(),
      );
      release();
      assert.deepEqual(said, ['test run: no check slot taken (the Brewery names no work root)']);
    } finally {
      removeTree(empty.path);
    }
  });

  it('goes on without a slot, and says so, where its lock cannot be taken', async () => {
    brewing([]);
    const release = await gateTestRun(session('../escape'), deps());
    release();
    assert.equal(said.length, 1, said.join('\n'));
    assert.match(said[0] ?? '', /^test run: no check slot taken \(.*path segment/);
    assert.equal(testRunsHeld(workRoot), 0);
  });

  it('reads the real clock and says its lines on standard output', () => {
    const before = Date.now();
    const read = realTestRunGate.now().getTime();
    assert.ok(read >= before && read <= Date.now() + 1_000, String(read));
    assert.equal(realTestRunGate.say, console.log);
  });

  it('sleeps for real for about as long as it is asked', async () => {
    const before = Date.now();
    await realTestRunGate.sleep(40);
    assert.ok(Date.now() - before >= 30, `slept ${Date.now() - before} ms`);
  });

  it('waits at most half an hour for a slot, looking every five seconds', () => {
    assert.deepEqual(
      [TEST_RUN_WAIT_MS, TEST_RUN_POLL_MS, realTestRunGate.waitMs, realTestRunGate.pollMs],
      [1_800_000, 5_000, 1_800_000, 5_000],
    );
  });
});
