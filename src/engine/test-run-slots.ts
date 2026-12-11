// The test runs a brewer makes inside its own session (the `testChanged` line of the Cellarman and
// the Gauger) take a check slot of the Brewery's cap while they run, and wait for one when the cap
// is reached (ADR 1788). A run holds its slot with a lock file in the work root, which the
// operating system releases when its process dies; `foedrum status` counts the locks held.

/** A brewer's test run that holds a check slot; `held` turns false once it is released. */
export interface TestRunLock {
  /** The run's owner: one path segment that names the attempt whose session runs the tests. */
  readonly owner: string;
  /** The lock file. */
  readonly path: string;
  readonly held: boolean;
  /** Releases the slot; does nothing once released. */
  release(): void;
}

export interface TestRunLockOptions {
  /** A path segment that names the attempt whose session runs the tests. */
  owner: string;
}

/** Takes the check slot of a brewer's test run in the work root, creating its lock file there. */
export const lockTestRun = (_workRoot: string, _options: TestRunLockOptions): TestRunLock => {
  throw new Error('not implemented');
};

/** How many brewer test runs hold a lock in the work root now; none when no run ever took one. */
export const testRunsHeld = (_workRoot: string): number => {
  throw new Error('not implemented');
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
export const awaitTestRunSlot = async (_options: AwaitTestRunSlotOptions): Promise<void> => {
  throw new Error('not implemented');
};
