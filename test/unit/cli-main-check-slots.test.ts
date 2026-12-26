// What `foedrum status` reads on the real machine for the check slots: the Brett steps
// of the Brewery's brewers and the cap the running serve recorded in its holder file. Real files
// and the default recipes; no process starts.

import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import { type DriverLock, lockDriver } from '../../src/engine/driver-lock.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { lockTestRun, type TestRunLock } from '../../src/engine/test-run-slots.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { removeTree } from '../../src/platform/remove.ts';
import type { Event } from '../../src/schemas/events.ts';
import { cannedGhLogin, MADE_UP_GH, noDenylist } from '../helpers/canned-gh.ts';
import { deepBrewStep } from '../helpers/deep-brew.ts';
import { config } from '../helpers/serve-brewery.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';
import { ttyStream } from '../helpers/tty-stream.ts';

const startsNothing: ExecProcess = async (file) => {
  const output = `${file}: not started in a unit test`;
  return { exitCode: null, stdout: '', stderr: output, output };
};
const madeUpPath = (name: string): string => (name === 'gh' ? MADE_UP_GH : `/made-up/bin/${name}`);

const startedAt = '2026-10-15T12:00:00.000Z';

describe('foedrum status reads the check slots as the driver counts them (ADR 1399)', () => {
  let brewery: TempDir;
  let workRoot: string;
  let held: DriverLock[];
  let runs: TestRunLock[];
  beforeEach(() => {
    brewery = makeTempDir('cli-check-slots');
    workRoot = join(brewery.path, 'work');
    held = [];
    runs = [];
    mkdirSync(join(brewery.path, '.foedrum'));
    writeFileSync(join(brewery.path, '.foedrum', 'local.jsonc'), JSON.stringify({ workRoot }));
  });
  afterEach(() => {
    for (const lock of held) lock.release();
    for (const lock of runs) lock.release();
    removeTree(brewery.path);
  });

  const brewing = (cap: number | undefined, events: Event[], leased: string[] = []): void => {
    writeFileSync(
      join(brewery.path, 'foedrum.jsonc'),
      config({ checkConcurrency: cap, openOrders: 20 }),
    );
    const writer = openSqliteEventStore(join(brewery.path, '.foedrum', 'index.db'));
    writer.withTransaction((tx) => {
      for (const event of events) tx.append(event);
      for (const batchId of leased) {
        tx.putBatchLease({ batchId, owner: 'cellar', expiresAt: new Date('2099-01-01T00:00:00Z') });
      }
    });
    writer.close();
  };
  const run = () =>
    cliFromCheckout(['status'], brewery.path, {
      exec: cannedGhLogin(startsNothing),
      resolve: madeUpPath,
      denylist: noDenylist,
      env: {},
    });
  const status = async (): Promise<string> => {
    const { exitCode, stdout, stderr } = await run();
    assert.equal(stderr, '');
    assert.equal(exitCode, 0);
    return stdout;
  };

  it("counts a started Brett step of the Brewery's brewers toward the cap", async () => {
    brewing(1, [...deepBrewStep(91, 'mutants', true), ...deepBrewStep(92, 'green', false)]);
    assert.match(await status(), /92-1 .*green #1 waits for a check slot \(1 of 1 running\)/);
  });

  it("counts a brewer's test run, which holds its lock in the work root, toward the cap (ADR 1788)", async () => {
    brewing(1, deepBrewStep(92, 'green', false));
    runs.push(lockTestRun(workRoot, { owner: 'cellarman-91-1-1' }));
    assert.match(await status(), /92-1 .*green #1 waits for a check slot \(1 of 1 running\)/);
  });

  it("counts a brewer's test run beside a running check step", async () => {
    brewing(2, [...deepBrewStep(91, 'green', true), ...deepBrewStep(92, 'green', false)]);
    runs.push(lockTestRun(workRoot, { owner: 'gauger-93-1-1' }));
    assert.match(await status(), /92-1 .*green #1 waits for a check slot \(2 of 2 running\)/);
  });

  it("counts a brewer's test run no more once it released its slot", async () => {
    brewing(1, deepBrewStep(92, 'green', false));
    lockTestRun(workRoot, { owner: 'cellarman-91-1-1' }).release();
    const stdout = await status();
    assert.match(stdout, /92-1 .*ready /);
    assert.doesNotMatch(stdout, /waits for a check slot/);
  });

  it('counts under the cap the running serve recorded and names the cap foedrum.jsonc sets now', async () => {
    brewing(4, [
      ...deepBrewStep(91, 'green', true),
      ...deepBrewStep(92, 'green', true),
      ...deepBrewStep(93, 'green', false),
    ]);
    held.push(
      lockDriver(workRoot, { brewery: 'Acme/Brewery', owner: 'cellar', checkConcurrency: 2 }),
    );
    assert.match(
      await status(),
      /93-1 .*green #1 waits for a check slot \(2 of 2 running; checkConcurrency 4 takes effect at serve's next tick\)/,
    );
  });

  it("says no cap takes effect at serve's next tick when foedrum.jsonc names none now", async () => {
    brewing(undefined, [
      ...deepBrewStep(91, 'green', true),
      ...deepBrewStep(92, 'green', true),
      ...deepBrewStep(93, 'green', false),
    ]);
    held.push(
      lockDriver(workRoot, { brewery: 'Acme/Brewery', owner: 'cellar', checkConcurrency: 2 }),
    );
    assert.match(
      await status(),
      /93-1 .*green #1 waits for a check slot \(2 of 2 running; no checkConcurrency takes effect at serve's next tick\)/,
    );
  });

  it('counts a serve that runs with no cap as uncapped, and names the cap foedrum.jsonc sets now (#1753)', async () => {
    // Three checks run beyond the cap of 2 that foedrum.jsonc names now; serve started under none.
    brewing(2, [
      ...deepBrewStep(91, 'green', true),
      ...deepBrewStep(92, 'green', true),
      ...deepBrewStep(93, 'green', true),
      ...deepBrewStep(94, 'green', false),
    ]);
    held.push(lockDriver(workRoot, { brewery: 'Acme/Brewery', owner: 'cellar' }));
    const stdout = await status();
    assert.doesNotMatch(stdout, /waits for a check slot/);
    assert.match(stdout, /checkConcurrency 2 takes effect at serve's next tick/);
  });

  it('counts under the cap foedrum.jsonc sets while no serve runs, whatever cap a dead serve left', async () => {
    brewing(4, [
      ...deepBrewStep(91, 'green', true),
      ...deepBrewStep(92, 'green', true),
      ...deepBrewStep(93, 'green', false),
    ]);
    // The holder file of a serve that died, with no lock held: it names a cap of 1.
    mkdirSync(join(workRoot, 'drivers'), { recursive: true });
    writeFileSync(
      join(workRoot, 'drivers', 'cellar.holder.json'),
      JSON.stringify({ pid: 4242, startedAt, checkConcurrency: 1 }),
    );
    const stdout = await status();
    assert.match(stdout, /93-1 .*ready /);
    assert.doesNotMatch(stdout, /waits for a check slot/);
    assert.doesNotMatch(stdout, /takes effect/);
  });

  it('names the concurrency the running serve recorded, which a change of foedrum.jsonc moves (#1758)', async () => {
    brewing(undefined, deepBrewStep(91, 'green', true));
    const serve = lockDriver(workRoot, {
      brewery: 'Acme/Brewery',
      owner: 'cellar',
      concurrency: 3,
    });
    held.push(serve);
    assert.ok((await status()).split('\n').includes('serve runs with concurrency 3'));
    serve.record({ concurrency: 1 });
    assert.ok((await status()).split('\n').includes('serve runs with concurrency 1'));
  });

  it('names no concurrency while no serve runs, whatever a dead serve left in its holder file: regression test', async () => {
    brewing(undefined, deepBrewStep(91, 'green', true));
    mkdirSync(join(workRoot, 'drivers'), { recursive: true });
    writeFileSync(
      join(workRoot, 'drivers', 'cellar.holder.json'),
      JSON.stringify({ pid: 4242, startedAt, concurrency: 3 }),
    );
    assert.doesNotMatch(await status(), /serve runs with concurrency/);
  });

  it('fails with the read error when the holder file of the running serve cannot be read', async () => {
    brewing(4, deepBrewStep(93, 'green', false));
    held.push(
      lockDriver(workRoot, { brewery: 'Acme/Brewery', owner: 'cellar', checkConcurrency: 2 }),
    );
    const holder = join(workRoot, 'drivers', 'cellar.holder.json');
    rmSync(holder);
    mkdirSync(holder);
    const { exitCode, stderr } = await run();
    assert.equal(exitCode, 1);
    assert.match(stderr, /EISDIR/);
  });

  describe('foedrum status <order> counts the slots as foedrum status does', () => {
    const ordered = async (issue: number): Promise<string> => {
      const { exitCode, stdout, stderr } = await cliFromCheckout(
        ['status', String(issue)],
        brewery.path,
        { exec: cannedGhLogin(startsNothing), resolve: madeUpPath, denylist: noDenylist, env: {} },
      );
      assert.equal(stderr, '');
      assert.equal(exitCode, 0);
      return stdout;
    };
    /** The row of `batchId` in a status, its columns closed up: their widths follow the other rows. */
    const rowOf = (stdout: string, batchId: string): string =>
      stdout
        .split('\n')
        .find((line) => line.trimStart().startsWith(`${batchId} `))
        ?.trim()
        .replace(/ {2,}/g, ' ') ?? '';
    // The batches 90 runs a check of, and 91 and 92 wait with one.
    const queued = (leased: string[]): void =>
      brewing(
        2,
        [
          ...deepBrewStep(90, 'green', true),
          ...deepBrewStep(91, 'green', false),
          ...deepBrewStep(92, 'green', false),
        ],
        leased,
      );

    it('shows the check-slot wait that foedrum status shows for the batch', async () => {
      brewing(1, [...deepBrewStep(91, 'mutants', true), ...deepBrewStep(92, 'green', false)]);
      const row = rowOf(await ordered(92), '92-1');
      assert.match(row, /green #1 waits for a check slot \(1 of 1 running\)/);
      assert.equal(row, rowOf(await status(), '92-1'));
    });

    it("shows the wait for a slot that a brewer's test run holds", async () => {
      brewing(1, deepBrewStep(92, 'green', false));
      runs.push(lockTestRun(workRoot, { owner: 'cellarman-91-1-1' }));
      const row = rowOf(await ordered(92), '92-1');
      assert.match(row, /green #1 waits for a check slot \(1 of 1 running\)/);
      assert.equal(row, rowOf(await status(), '92-1'));
    });

    it("shows the wait under the running serve's cap, with the cap that takes effect next", async () => {
      brewing(4, [
        ...deepBrewStep(91, 'green', true),
        ...deepBrewStep(92, 'green', true),
        ...deepBrewStep(93, 'green', false),
      ]);
      held.push(
        lockDriver(workRoot, { brewery: 'Acme/Brewery', owner: 'cellar', checkConcurrency: 2 }),
      );
      const row = rowOf(await ordered(93), '93-1');
      assert.match(
        row,
        /green #1 waits for a check slot \(2 of 2 running; checkConcurrency 4 takes effect at serve's next tick\)/,
      );
      assert.equal(row, rowOf(await status(), '93-1'));
    });

    it('holds a check back behind the checks of batches a driver holds a lease of', async () => {
      queued(['91-1']);
      assert.match(
        rowOf(await ordered(92), '92-1'),
        /green #1 waits for a check slot \(1 of 2 running\)/,
      );
    });

    it('holds no check back behind the checks of batches no driver holds: regression test', async () => {
      queued([]);
      const stdout = await ordered(92);
      assert.match(stdout, /92-1 .*ready /);
      assert.doesNotMatch(stdout, /waits for a check slot/);
    });

    it('prints none of the lines foedrum status puts above its batches: regression test', async () => {
      // A serve with a concurrency and no cap, where foedrum.jsonc names one now: both get a line.
      brewing(2, deepBrewStep(91, 'green', true));
      held.push(lockDriver(workRoot, { brewery: 'Acme/Brewery', owner: 'cellar', concurrency: 3 }));
      const board = (await status()).split('\n');
      assert.ok(board.includes('serve runs with concurrency 3'), board.join('\n'));
      assert.ok(
        board.some((line) => line.startsWith('serve runs with no checkConcurrency; ')),
        board.join('\n'),
      );
      assert.equal(
        await ordered(91),
        [
          '1 batch',
          '',
          '  91-1  #91  running  green #1 started',
          '',
          'planning: none reported',
          'brewing: none reported',
          '',
        ].join('\n'),
      );
    });
  });

  describe('the watch board counts the slots as foedrum status does', () => {
    // The batches 90 runs a check of, and 91 and 92 wait with one: the free slot of a cap of 2 goes
    // to 91 when a driver holds its batch, and to 92 when none does.
    const queued = (leased: string[]): void =>
      brewing(
        2,
        [
          ...deepBrewStep(90, 'green', true),
          ...deepBrewStep(91, 'green', false),
          ...deepBrewStep(92, 'green', false),
        ],
        leased,
      );

    // The first board of `status --watch`, ended by a stop signal once a row of batch 92 is drawn.
    const watched = async (): Promise<string> => {
      const { stream, writes } = ttyStream((text) => {
        if (text.includes('#92')) process.emit('SIGBREAK', 'SIGBREAK');
      }, 200);
      const result = await cliFromCheckout(['status', '--watch'], brewery.path, {
        exec: cannedGhLogin(startsNothing),
        resolve: madeUpPath,
        denylist: noDenylist,
        board: { stream, env: { TERM: 'xterm' } },
        env: {},
      });
      assert.deepEqual(result, { exitCode: 0, stdout: '', stderr: '' });
      return writes.join('');
    };

    it("counts a started Brett step toward the cap, which foedrum.jsonc's recipes name", async () => {
      brewing(1, [...deepBrewStep(91, 'mutants', true), ...deepBrewStep(92, 'green', false)]);
      assert.match(await watched(), /#92 .*green #1 waits for a check slot \(1 of 1 running\)/);
    });

    it('holds a check back only behind the checks of batches a driver holds a lease of', async () => {
      queued(['91-1']);
      assert.match(await watched(), /#92 [^\n]*green #1 waits for a check slot \(1 of 2 running\)/);
    });

    it('holds no check back behind the checks of batches no driver holds', async () => {
      queued([]);
      assert.doesNotMatch(await watched(), /#92 [^\n]*waits for a check slot/);
    });

    it('counts a serve that runs with no cap as uncapped, and names the cap foedrum.jsonc sets now (#1753)', async () => {
      brewing(2, [
        ...deepBrewStep(90, 'green', true),
        ...deepBrewStep(91, 'green', true),
        ...deepBrewStep(93, 'green', true),
        ...deepBrewStep(92, 'green', false),
      ]);
      held.push(lockDriver(workRoot, { brewery: 'Acme/Brewery', owner: 'cellar' }));
      const board = await watched();
      assert.doesNotMatch(board, /waits for a check slot/);
      assert.match(board, /checkConcurrency 2 takes effect at serve's next tick/);
    });

    it('counts under the cap the running serve recorded and names the cap foedrum.jsonc sets now', async () => {
      brewing(4, [
        ...deepBrewStep(90, 'green', true),
        ...deepBrewStep(91, 'green', true),
        ...deepBrewStep(92, 'green', false),
      ]);
      held.push(
        lockDriver(workRoot, { brewery: 'Acme/Brewery', owner: 'cellar', checkConcurrency: 2 }),
      );
      // The board puts what follows the row's semicolon on a line under it.
      assert.match(
        await watched(),
        /#92 [^\n]*green #1 waits for a check slot \(2 of 2 running[^\n]*\n {2}checkConcurrency 4 takes effect at serve's next tick\)/,
      );
    });
  });

  it('counts under the cap foedrum.jsonc sets when no work root reads', async () => {
    // A local.jsonc that does not read names no work root, so no holder file is looked for.
    writeFileSync(join(brewery.path, '.foedrum', 'local.jsonc'), '{ not json');
    brewing(1, [...deepBrewStep(91, 'green', true), ...deepBrewStep(92, 'green', false)]);
    const stdout = await status();
    assert.match(stdout, /92-1 .*green #1 waits for a check slot \(1 of 1 running\)/);
    assert.doesNotMatch(stdout, /takes effect/);
  });
});
