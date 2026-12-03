// foedrum wind-down through cliFromCheckout (ADR 0472): the command asks for serve's own lock in the
// work root the Brewery's files name, so a lock of an interactive session does not let it through.
// Real files and a real lock, and no process: gh answers from captured output (ADR 0086).

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import { type DriverLock, lockDriver } from '../../src/engine/driver-lock.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { cannedGhLogin, MADE_UP_GH, noDenylist } from '../helpers/canned-gh.ts';
import { config } from '../helpers/serve-brewery.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const startsNothing: ExecProcess = async (file) => {
  const output = `${file}: not started in a unit test`;
  return { exitCode: null, stdout: '', stderr: output, output };
};
const madeUpPath = (name: string): string => (name === 'gh' ? MADE_UP_GH : `/made-up/bin/${name}`);

describe('foedrum wind-down asks for the lock of serve in the work root of the files (ADR 0472)', () => {
  let brewery: TempDir;
  let store: string;
  let workRoot: string;
  let held: DriverLock[];

  beforeEach(() => {
    brewery = makeTempDir('cli-wind-down');
    store = join(brewery.path, '.foedrum', 'index.db');
    workRoot = join(brewery.path, 'work');
    held = [];
    mkdirSync(join(brewery.path, '.foedrum'));
    writeFileSync(join(brewery.path, 'foedrum.jsonc'), config());
    writeFileSync(join(brewery.path, '.foedrum', 'local.jsonc'), JSON.stringify({ workRoot }));
    // The command writes to a store that exists and never creates one.
    openSqliteEventStore(store).close();
  });
  afterEach(() => {
    for (const lock of held) lock.release();
    removeTree(brewery.path);
  });

  const windDown = () =>
    cliFromCheckout(['wind-down'], brewery.path, {
      exec: cannedGhLogin(startsNothing),
      resolve: madeUpPath,
      denylist: noDenylist,
    });
  const types = (): string[] => {
    const reader = openSqliteEventStore(store, { readOnly: true });
    try {
      return reader.eventsAfter(0).map(({ event }) => event.type);
    } finally {
      reader.close();
    }
  };

  it('is refused while only an interactive session holds a lock in that work root, appending nothing', async () => {
    held.push(lockDriver(workRoot, { brewery: 'Acme/Brewery', owner: 'session-1' }));
    const { exitCode, stdout, stderr } = await windDown();
    assert.notEqual(exitCode, 0, stdout);
    assert.match(stderr, /foedrum serve does not run/);
    assert.deepStrictEqual(types(), []);
  });

  it('is recorded while serve holds its lock in that work root', async () => {
    held.push(lockDriver(workRoot, { brewery: 'Acme/Brewery', owner: 'cellar' }));
    const { exitCode, stdout, stderr } = await windDown();
    assert.equal(stderr, '');
    assert.equal(exitCode, 0);
    assert.match(stdout, /^The Brewery is winding down/);
    assert.deepStrictEqual(types(), ['wind_down.started']);
  });
});
