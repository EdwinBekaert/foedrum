// What a brewer's own test run (`scripts/test-changed.ts`) does before it starts the tests and after
// they end: it waits for a check slot and holds one while it runs. The engine gives a
// brewer's session the Brewery's folder and the owner of its runs; without both the run is a
// person's or a check step's, which holds its slot already, and takes none. A run that cannot read
// the Brewery's slots (a sandbox that hides its folder) goes on without one and says so, and never
// waits for what it cannot see.

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { breweryRecipes, loadBrewery } from '../engine/brewery-files.ts';
import { mayStartTestRun } from '../engine/check-slots.ts';
import { driverRecordedCap } from '../engine/driver-lock.ts';
import { openSqliteEventStore } from '../engine/sqlite-event-store.ts';
import { awaitTestRunSlot, lockTestRun, testRunsHeld } from '../engine/test-run-slots.ts';
import { messageOf } from '../platform/errors.ts';
import { CELLAR_OWNER } from '../schemas/commands.ts';
import { BREWERY_DIR_VAR, TEST_RUN_OWNER_VAR } from '../schemas/runner-env.ts';
import { readBreweryConfig, storePath, workRootOfFiles } from './serve-config.ts';
import { boardSlots, boardState } from './status-watch-reads.ts';

/** What the gate reads of the machine; a test gives its own. */
export interface TestRunGateDeps {
  /** The user's home folder, where a work root is looked for when the Brewery names none. */
  home: string;
  /** Says a line to the brewer that runs the tests. */
  say: (line: string) => void;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  /** The longest a run waits for a slot. */
  waitMs: number;
  /** How long between two looks at the slots. */
  pollMs: number;
}

export const TEST_RUN_WAIT_MS = 30 * 60_000;
export const TEST_RUN_POLL_MS = 5_000;

export const realTestRunGate: TestRunGateDeps = {
  home: homedir(),
  say: console.log,
  now: () => new Date(),
  sleep: (ms) => sleep(ms),
  waitMs: TEST_RUN_WAIT_MS,
  pollMs: TEST_RUN_POLL_MS,
};

// The Brewery's slots as `foedrum status` reads them, over a store opened for reading only.
const openSlots = (dir: string, { home, now }: TestRunGateDeps) => {
  const read = (...path: string[]): string | undefined => {
    const file = join(dir, ...path);
    return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  };
  const files = { config: read('foedrum.jsonc'), local: read('.foedrum', 'local.jsonc') };
  const workRoot = workRootOfFiles(files, home);
  if (workRoot === undefined) throw new Error('the Brewery names no work root');
  const { brewers } = loadBrewery(dir);
  const storeFile = storePath(dir);
  if (!existsSync(storeFile)) throw new Error(`the Brewery has no event store at ${storeFile}`);
  const store = openSqliteEventStore(storeFile, { readOnly: true });
  const state = boardState(store);
  // A store that cannot be read shows here, before the run waits for it.
  state();
  const slots = boardSlots({
    config: () => readBreweryConfig(files.config, dir),
    recipes: () => breweryRecipes(dir),
    brewers: () => brewers,
    workRoot: () => workRoot,
    servedCheckConcurrency: () => driverRecordedCap(workRoot, CELLAR_OWNER),
    testRunsHeld: () => testRunsHeld(workRoot),
    now,
  });
  return {
    workRoot,
    close: () => store.close(),
    mayStart: () => {
      const current = state();
      return mayStartTestRun(current, slots({ state: current, leased: new Set() }));
    },
  };
};

const noSlot = (deps: TestRunGateDeps, error: unknown): (() => void) => {
  deps.say(`test run: no check slot taken (${messageOf(error).replace(/\s+/g, ' ')})`);
  return () => {};
};

/**
 * Waits for a check slot and takes it, for the run of a brewer's session `env` describes; resolves
 * with the function that releases it. Rejects when no slot came by the deadline.
 */
export const gateTestRun = async (
  env: Readonly<Record<string, string | undefined>>,
  deps: TestRunGateDeps,
): Promise<() => void> => {
  const dir = env[BREWERY_DIR_VAR];
  const owner = env[TEST_RUN_OWNER_VAR];
  if (dir === undefined || owner === undefined) return () => {};
  let opened: ReturnType<typeof openSlots>;
  try {
    opened = openSlots(dir, deps);
  } catch (error) {
    return noSlot(deps, error);
  }
  // A look that throws (a work root the run may read but not write) ends the wait with no slot; a
  // wait is said once, since a brewer's shell kills a command that prints nothing for two minutes.
  let failed: { error: unknown } | undefined;
  let said = false;
  const look = (): boolean => {
    try {
      const free = opened.mayStart();
      if (!free && !said) deps.say('test run: waits for a check slot');
      said ||= !free;
      return free;
    } catch (error) {
      failed = { error };
      return true;
    }
  };
  try {
    await awaitTestRunSlot({
      mayStart: look,
      sleep: deps.sleep,
      now: deps.now,
      deadlineAt: new Date(deps.now().getTime() + deps.waitMs),
      pollMs: deps.pollMs,
    });
  } finally {
    opened.close();
  }
  if (failed !== undefined) return noSlot(deps, failed.error);
  try {
    const lock = lockTestRun(opened.workRoot, { owner });
    return () => lock.release();
  } catch (error) {
    // A work root that cannot be written (a sandbox keeps it read-only) holds no lock.
    return noSlot(deps, error);
  }
};
