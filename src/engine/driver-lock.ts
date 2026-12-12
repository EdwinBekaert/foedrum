// One Brewery per work root, and one process per driver (docs/design/engine/drivers.md). The work
// root records the Brewery it belongs to, and every driver of that Brewery (the Cellar, each
// interactive session) holds a lock of its own there, which the operating system releases when
// its process dies.
//
// On macOS and Linux the lock is an fcntl lock, which belongs to the process, not to the file
// handle: closing any handle to the file drops every lock the process holds on it. So nothing in
// Foedrum may open drivers/*.lock except lockDriver and driverRuns, and both only through
// takeFileLock, whose SQLite connection keeps the lock of the process when another connection of it
// closes; any other open and close in the same process, even a read, would free the lock while the
// driver still runs.

import { linkSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { errorCode } from '../platform/errors.ts';
import { type FileLock, takeFileLock } from '../platform/file-lock.ts';
import { replaceFileSync } from '../platform/replace-file.ts';
import { Repo } from '../schemas/events.ts';
import { PathSafeId } from '../schemas/ids.ts';
import { readJsonc } from '../schemas/read.ts';
import { BreweryMarker, DriverHolder } from '../schemas/work-root.ts';

/**
 * A driver's held lock; `held` turns false once it is released. The driver keeps this object for
 * its whole run: the lock lives in the SQLite database it holds, and garbage collection of that
 * database would close it and free the lock.
 */
export interface DriverLock {
  /** The driver's owner: the name its leases carry, the same across its restarts. */
  readonly owner: string;
  /** The lock file. */
  readonly path: string;
  readonly held: boolean;
  /**
   * Writes the counts the driver runs with into its holder file, for `foedrum status`, in place of
   * those it recorded before; does nothing once released, or once another process's holder file
   * stands in its place.
   */
  record(counts: HolderCounts): void;
  /** Releases the lock; does nothing once released. */
  release(): void;
}

/** The counts a driver records in its holder file: `checkConcurrency` is absent for no cap. */
export interface HolderCounts {
  concurrency: number;
  checkConcurrency?: number;
}

export interface DriverLockOptions {
  /** `owner/name` of the Brewery repository. */
  brewery: string;
  /** A path segment: `cellar`, or a session's id that the session keeps when it is resumed. */
  owner: string;
  /** This process; recorded with the lock for the refusal message only. Default `process.pid`. */
  pid?: number;
  /** Default the system clock. */
  now?: () => Date;
  /**
   * How long to wait for a lock that another process holds before refusing; default 2 s, since
   * Windows may free the lock of a process that died a little late.
   */
  waitMs?: number;
  /** The cap on check steps the driver runs with, recorded for `foedrum status`; none when it has none. */
  checkConcurrency?: number;
  /** How many batches the driver lets be Ordered or Brewing at once, recorded for `foedrum status`; serve's only. */
  concurrency?: number;
  /** Takes the lock file's lock; default `takeFileLock`. A test's fake sees the order of the release. */
  takeLock?: (path: string, waitMs: number) => FileLock | undefined;
  /** Renames the holder file's partial copy over it; default `renameSync`. A test's fake fails it. */
  rename?: (from: string, to: string) => void;
}

/** The work root belongs to another Brewery. */
export class OtherBreweryError extends Error {
  readonly marker: string;
  readonly brewery: string;

  constructor(marker: string, brewery: string, ours: string) {
    super(
      `The work root belongs to the Brewery ${brewery} (${marker}), not ${ours}: give this Brewery a work root of its own`,
    );
    this.name = 'OtherBreweryError';
    this.marker = marker;
    this.brewery = brewery;
  }
}

/** Another process runs this driver: its lock is taken. */
export class DriverRunningError extends Error {
  readonly path: string;
  readonly holder: DriverHolder | undefined;

  constructor(owner: string, path: string, holder: DriverHolder | undefined) {
    const by =
      holder === undefined ? '' : ` by process ${holder.pid}, started at ${holder.startedAt}`;
    super(
      `The driver ${owner} already runs on this work root: its lock ${path} is held${by}. Stop it first, or resume it there`,
    );
    this.name = 'DriverRunningError';
    this.path = path;
    this.holder = holder;
  }
}

/** Windows may free the lock of a process that died a little after the process is gone. */
const WAIT_MS = 2_000;

// Claims the work root for the Brewery, or checks that it is the Brewery's. The marker is made
// whole next to its place and linked in, so it appears complete and only once, whoever is first.
const claimWorkRoot = (workRoot: string, brewery: string, pid: number): void => {
  const marker = join(workRoot, 'brewery.json');
  const draft = join(workRoot, `brewery.json.${pid}.draft`);
  writeFileSync(draft, `${JSON.stringify({ brewery })}\n`);
  try {
    linkSync(draft, marker);
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw error;
  } finally {
    rmSync(draft, { force: true });
  }
  // A BOM or CRLF from an editor is fine; anything but exactly a Brewery is not.
  const read = readJsonc(readFileSync(marker, 'utf8'), BreweryMarker);
  if (!read.valid) {
    throw new Error(
      `The work root's Brewery marker ${marker} cannot be read (${read.reason}): remove it only when no other Brewery uses this work root`,
    );
  }
  const recorded = read.value.brewery;
  // GitHub names are case-insensitive.
  if (recorded.toLowerCase() !== brewery.toLowerCase()) {
    throw new OtherBreweryError(marker, recorded, brewery);
  }
};

// For a refusal's message: a holder file that cannot be read names no one.
const holderOf = (path: string): DriverHolder | undefined => {
  try {
    const read = readJsonc(readFileSync(path, 'utf8'), DriverHolder);
    return read.valid ? read.value : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Whether a driver of any owner holds its lock in the work root now: the Cellar, or an interactive
 * session. It takes no lock for longer than its own look, and waits for none. Given an `owner`,
 * whether that owner's driver holds its lock.
 */
export const driverRuns = (workRoot: string, owner?: string): boolean => {
  let names: string[];
  try {
    names = readdirSync(join(workRoot, 'drivers'));
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return false;
    throw error;
  }
  // The lock files go through takeFileLock, as the header says: a lock it takes is let
  // go at once.
  return names
    .filter((name) => (owner === undefined ? name.endsWith('.lock') : name === `${owner}.lock`))
    .some((name) => {
      const taken = takeFileLock(join(workRoot, 'drivers', name), 0);
      taken?.release();
      return taken === undefined;
    });
};

/**
 * What the holder file of driver `owner` records, when the driver runs; none when it does not run, or
 * its holder file is missing or broken. A file that cannot be read for another reason throws: it is
 * no file of no cap.
 */
const holderOfRunning = (workRoot: string, owner: string): DriverHolder | undefined => {
  if (!driverRuns(workRoot, owner)) return undefined;
  let text: string;
  try {
    text = readFileSync(join(workRoot, 'drivers', `${owner}.holder.json`), 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined;
    throw error;
  }
  const read = readJsonc(text, DriverHolder);
  return read.valid ? read.value : undefined;
};

/** The `checkConcurrency` that driver `owner` records in its holder file; none when it records none. */
export const driverCheckConcurrency = (workRoot: string, owner: string): number | undefined =>
  holderOfRunning(workRoot, owner)?.checkConcurrency;

/** The `concurrency` that driver `owner` records in its holder file; none when it records none. */
export const driverConcurrency = (workRoot: string, owner: string): number | undefined =>
  holderOfRunning(workRoot, owner)?.concurrency;

/**
 * What the holder file of driver `owner` records of its cap: the cap, or `none` for a driver that
 * ran with no cap; undefined when it does not run or its file is not there. A file that is there
 * and does not read (empty, half written, another shape) throws, as one that cannot be read does:
 * it is no cap of any kind.
 */
export const driverRecordedCap = (workRoot: string, owner: string): number | 'none' | undefined => {
  if (!driverRuns(workRoot, owner)) return undefined;
  const path = join(workRoot, 'drivers', `${owner}.holder.json`);
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined;
    throw error;
  }
  const read = readJsonc(text, DriverHolder);
  if (!read.valid) throw new Error(`The holder file ${path} does not read: ${read.reason}`);
  return read.value.checkConcurrency ?? 'none';
};

/**
 * Takes the lock of driver `owner` of `brewery` on the work root, creating the work root when
 * missing. Throws `OtherBreweryError` when the work root is another Brewery's, and
 * `DriverRunningError` when a live process holds the driver's lock. A lock whose process died is
 * free: its file lock died with it, so it is taken over without any cleanup.
 */
export const lockDriver = (workRoot: string, options: DriverLockOptions): DriverLock => {
  const {
    brewery,
    owner,
    pid = process.pid,
    now = () => new Date(),
    waitMs = WAIT_MS,
    concurrency,
    checkConcurrency,
    takeLock = takeFileLock,
    rename,
  } = options;
  if (!Repo.safeParse(brewery).success) {
    throw new Error(`The Brewery ${JSON.stringify(brewery)} is no owner/name`);
  }
  if (!PathSafeId.safeParse(owner).success) {
    throw new Error(`The driver owner ${JSON.stringify(owner)} must be one path segment`);
  }
  mkdirSync(join(workRoot, 'drivers'), { recursive: true });
  claimWorkRoot(workRoot, brewery, pid);

  const path = join(workRoot, 'drivers', `${owner}.lock`);
  const holderPath = join(workRoot, 'drivers', `${owner}.holder.json`);
  // A SQLite database in exclusive locking mode (takeFileLock): no stale lock to detect, and no
  // pid that a new process may reuse. A held lock is waited for `waitMs`.
  const lock = takeLock(path, waitMs);
  if (lock === undefined) throw new DriverRunningError(owner, path, holderOf(holderPath));
  // Written under the lock, for the message a refused driver shows and the cap `foedrum status`
  // names; no driver decides by it. When it cannot be written, the lock goes too: no
  // handle would be left to release it.
  const holder: DriverHolder = {
    pid,
    startedAt: now().toISOString(),
    ...(concurrency === undefined ? {} : { concurrency }),
    ...(checkConcurrency === undefined ? {} : { checkConcurrency }),
  };
  try {
    writeFileSync(holderPath, `${JSON.stringify(holder)}\n`);
  } catch (error) {
    lock.release();
    throw error;
  }
  let held = true;
  // Whether the holder file is this process's: one that is missing, broken or another process's
  // (a restarted serve's) is never written or removed.
  const holderIsOurs = (): boolean => {
    try {
      const current = readJsonc(readFileSync(holderPath, 'utf8'), DriverHolder);
      return (
        current.valid &&
        current.value.pid === holder.pid &&
        current.value.startedAt === holder.startedAt
      );
    } catch {
      return false;
    }
  };
  return {
    owner,
    path,
    get held() {
      return held;
    },
    record(counts) {
      if (!held || !holderIsOurs()) return;
      const { startedAt } = holder;
      // Renamed over the file: `foedrum status` reads it while serve runs, never half written.
      const partial = `${holderPath}.tmp`;
      writeFileSync(partial, `${JSON.stringify({ pid, startedAt, ...counts })}\n`);
      replaceFileSync(partial, holderPath, rename === undefined ? {} : { rename });
    },
    release() {
      if (!held) return;
      held = false;
      // The file first, while the lock keeps every other process from writing its own: one removed
      // after the lock went could be a restarted serve's. A file a scanner keeps busy must not keep
      // the lock taken, so the lock goes however the removal ends.
      try {
        if (holderIsOurs()) rmSync(holderPath, { force: true });
      } catch {
        // Missing or unreadable: the next holder overwrites it.
      } finally {
        lock.release();
      }
    },
  };
};
