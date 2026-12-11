// What reads the brewers' test runs that hold a check slot (ADR 1788): the slots `foedrum status`
// and the watch board build, and the lock files of the runs. Real files in a temp directory; no
// process starts.

import assert from 'node:assert/strict';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { breweryCheckSlots } from '../../src/cli/commands.ts';
import { boardSlots } from '../../src/cli/status-watch-reads.ts';
import { loadBrewery } from '../../src/engine/brewery-files.ts';
import { emptyState } from '../../src/engine/fold.ts';
import { lockTestRun, testRunsHeld } from '../../src/engine/test-run-slots.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import { breweryConfig } from '../helpers/brewery-config.ts';
import { checkRecipes } from '../helpers/check-batches.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const config = () =>
  BreweryConfig.parse(
    breweryConfig({
      brewery: 'acme/brewery',
      users: ['ada'],
      repositories: {},
      checkConcurrency: 3,
    }),
  );
const now = () => new Date('2026-12-11T10:00:00.000Z');
const reads = { state: emptyState, leased: new Set<string>() };

describe("the slots count the brewers' test runs (ADR 1788)", () => {
  it('carries the runs that hold a slot into the slots foedrum status reads', () => {
    const slots = breweryCheckSlots(
      { config, recipes: () => checkRecipes, now, testRunsHeld: () => 2 },
      reads,
    );
    assert.equal(slots?.testRuns, 2);
  });

  it('carries no count when the context reads no runs', () => {
    const slots = breweryCheckSlots({ config, recipes: () => checkRecipes, now }, reads);
    assert.equal(slots?.testRuns, undefined);
  });

  describe('on the watch board', () => {
    let brewery: TempDir;
    beforeEach(() => {
      brewery = makeTempDir('test-run-slot-reads');
    });
    afterEach(() => removeTree(brewery.path));

    it('reads the runs held at each board, in the work root the watch found', () => {
      const { brewers } = loadBrewery(brewery.path);
      const held = [3, 1];
      const asked: (string | undefined)[] = [];
      const slots = boardSlots({
        config,
        recipes: () => checkRecipes,
        brewers: () => brewers,
        workRoot: () => '/work',
        servedCheckConcurrency: () => undefined,
        testRunsHeld: (root) => {
          asked.push(root);
          return held.shift() ?? 0;
        },
        now,
      });
      assert.equal(slots(reads)?.testRuns, 3);
      assert.equal(slots(reads)?.testRuns, 1);
      assert.deepEqual(asked, ['/work', '/work']);
    });
  });
});

describe("the lock files of the brewers' test runs (ADR 1788)", () => {
  let workRoot: TempDir;
  beforeEach(() => {
    workRoot = makeTempDir('test-run-lock-files');
  });
  afterEach(() => removeTree(workRoot.path));

  it('refuses a second run of an owner whose lock is held', () => {
    const first = lockTestRun(workRoot.path, { owner: 'cellarman-91-1-1' });
    try {
      assert.throws(
        () => lockTestRun(workRoot.path, { owner: 'cellarman-91-1-1' }),
        /cellarman-91-1-1 already holds its lock/,
      );
    } finally {
      first.release();
    }
  });

  it('reports a folder of locks that cannot be read, never counts it as none', () => {
    writeFileSync(join(workRoot.path, 'test-runs'), 'not a folder');
    assert.throws(() => testRunsHeld(workRoot.path));
  });

  it('counts only the lock files of the folder', () => {
    const run = lockTestRun(workRoot.path, { owner: 'cellarman-91-1-1' });
    try {
      writeFileSync(join(workRoot.path, 'test-runs', 'notes.txt'), 'not a lock');
      assert.equal(testRunsHeld(workRoot.path), 1);
    } finally {
      run.release();
    }
  });

  it('removes its lock file when it is released, so finished runs leave none behind', () => {
    const first = lockTestRun(workRoot.path, { owner: 'cellarman-91-1-1' });
    const second = lockTestRun(workRoot.path, { owner: 'gauger-92-1-1' });
    assert.ok(existsSync(first.path));
    first.release();
    assert.equal(existsSync(first.path), false);
    // SQLite keeps a journal beside a lock that is held.
    assert.deepEqual(
      readdirSync(join(workRoot.path, 'test-runs')).filter((name) => name.endsWith('.lock')),
      ['gauger-92-1-1.lock'],
    );
    second.release();
    assert.deepEqual(readdirSync(join(workRoot.path, 'test-runs')), []);
  });

  it('takes the same owner again once its run released: a session runs its tests more than once', () => {
    lockTestRun(workRoot.path, { owner: 'cellarman-91-1-1' }).release();
    const again = lockTestRun(workRoot.path, { owner: 'cellarman-91-1-1' });
    try {
      assert.equal(testRunsHeld(workRoot.path), 1);
    } finally {
      again.release();
    }
  });
});
