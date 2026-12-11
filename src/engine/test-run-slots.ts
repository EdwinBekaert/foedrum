// The test runs a brewer makes inside its own session (the `testChanged` line of the Cellarman and
// the Gauger) take a check slot of the Brewery's cap while they run, and wait for one when the cap
// is reached (ADR 1788). A run holds its slot with a lock file in the work root, which the
// operating system releases when its process dies; `foedrum status` counts the locks held.

import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { errorCode } from '../platform/errors.ts';
import { takeFileLock } from '../platform/file-lock.ts';
import { PathSafeId } from '../schemas/ids.ts';
import type { AttemptRef } from './attempt-key.ts';

/** The variable that gives a brewer's session the Brewery's folder, where its run finds the slots. */
export const BREWERY_DIR_VAR = 'FOEDRUM_BREWERY_DIR';

/** The variable that gives a brewer's session the owner its test run holds its slot under. */
export const TEST_RUN_OWNER_VAR = 'FOEDRUM_TEST_RUN_OWNER';

/** The owner of the test runs of attempt `ref`: one path segment, the attempt's three parts. */
export const testRunOwner = (ref: AttemptRef): string =>
  `${ref.stepId}-${ref.batchId}-${ref.attempt}`;

/** A brewer's test run that holds a check slot; `held` turns false once it is released. */
export interface TestRunLock {
  /** The run's owner: one path segment that names the attempt whose session runs the tests. */
  readonly owner: string;
  /** The lock file. */
  readonly path: string;
  readonly held: boolean;
  /** Releases the slot and removes its lock file; does nothing once released. */
  release(): void;
}

export interface TestRunLockOptions {
  /** A path segment that names the attempt whose session runs the tests. */
  owner: string;
  /** Removes the lock file once the slot is released; a test gives one that fails. */
  remove?: (path: string) => void;
}

// The lock files go through takeFileLock, as drivers/*.lock do (src/engine/driver-lock.ts): no other
// open of a test-runs/*.lock file may exist, or an fcntl lock of this process would be dropped.
const lockPath = (workRoot: string, name: string): string => join(workRoot, 'test-runs', name);

// Windows may free the lock of a process that died a little after the process is gone.
const WAIT_MS = 2_000;

/**
 * Takes the check slot of a brewer's test run in the work root, creating its lock file there.
 * Throws when another process holds the lock of the same owner.
 */
export const lockTestRun = (
  workRoot: string,
  { owner, remove = (path) => rmSync(path, { force: true }) }: TestRunLockOptions,
): TestRunLock => {
  if (!PathSafeId.safeParse(owner).success) {
    throw new Error(`The test run owner ${JSON.stringify(owner)} must be one path segment`);
  }
  mkdirSync(join(workRoot, 'test-runs'), { recursive: true });
  const path = lockPath(workRoot, `${owner}.lock`);
  const lock = takeFileLock(path, WAIT_MS);
  if (lock === undefined) throw new Error(`The test run ${owner} already holds its lock ${path}`);
  let held = true;
  return {
    owner,
    path,
    get held() {
      return held;
    },
    release() {
      if (!held) return;
      held = false;
      lock.release();
      // The slot is free once the lock is released; a file that stays (Windows refuses to remove one
      // another process's look holds open) is counted as free by the next look.
      try {
        remove(path);
      } catch {
        // Left behind, never an error of a finished run.
      }
    },
  };
};

/** How many brewer test runs hold a lock in the work root now; none when no run ever took one. */
export const testRunsHeld = (workRoot: string): number => {
  let names: string[];
  try {
    names = readdirSync(join(workRoot, 'test-runs'));
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return 0;
    throw error;
  }
  // A lock this look takes is let go at once.
  return names
    .filter((name) => name.endsWith('.lock'))
    .filter((name) => {
      const taken = takeFileLock(lockPath(workRoot, name), 0);
      taken?.release();
      return taken === undefined;
    }).length;
};

export interface AwaitTestRunSlotOptions {
  /** Whether a slot is free now: `mayStartTestRun` over the folded state, read anew at each call. */
  mayStart: () => boolean;
  /** Waits `ms`; a test's fake moves its clock. */
  sleep: (ms: number) => Promise<void>;
  /** The time. */
  now: () => Date;
  /** The latest a run waits for a slot; the wait ends with an error that names it. */
  deadlineAt: Date;
  /** How long between two looks at the slots. */
  pollMs: number;
}

/**
 * Resolves once a slot is free, looking at `pollMs` intervals; it rejects with an error that says it
 * waited for a check slot until `deadlineAt` once that time has come.
 */
export const awaitTestRunSlot = async ({
  mayStart,
  sleep,
  now,
  deadlineAt,
  pollMs,
}: AwaitTestRunSlotOptions): Promise<void> => {
  while (!mayStart()) {
    const left = deadlineAt.getTime() - now().getTime();
    if (left <= 0) {
      throw new Error(`The test run waited for a check slot until ${deadlineAt.toISOString()}`);
    }
    await sleep(Math.min(pollMs, left));
  }
};
