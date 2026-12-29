// `foedrum doctor`'s facts on the real machine, from the checkout `cwd`: the wiring main.ts runs.

import { existsSync, readFileSync } from 'node:fs';
import { homedir, release } from 'node:os';
import { rememberedByAgent } from '../engine/agent-memory.ts';
import { readBreweryFiles, readHouseYeast } from '../engine/brewery-files.ts';
import { brokenNames } from '../engine/broken-project.ts';
import { fold } from '../engine/fold.ts';
import {
  EVENT_STORE_VERSION,
  eventStoreVersion,
  openSqliteEventStore,
} from '../engine/sqlite-event-store.ts';
import { modelsUsed } from '../engine/tasting-suggestions.ts';
import { readDenylist } from '../platform/denylist.ts';
import { messageOf } from '../platform/errors.ts';
import { resolveExecutable } from '../platform/executables.ts';
import { execProcess } from '../platform/processes.ts';
import { runGitWith } from '../workspace/git.ts';
import type { DoctorFacts, TastingFact } from './doctor.ts';
import { type DoctorShell, gatherDoctorFacts } from './doctor-facts.ts';
import { readDoctorHouseYeast } from './doctor-house-yeast.ts';
import { type DoctorMapSources, readDoctorMap } from './doctor-map.ts';
import { storePath } from './serve-config.ts';

/**
 * The models the Brewery's brewer attempts reported, and its last slow serve loop, read from its
 * event log without creating or changing one; none where it has no log yet, and why where it
 * cannot be read, so a log this Foedrum cannot read never stops the rest of doctor's report. A log
 * in an older format is told by its version, not its refusal: the next brew or serve upgrades it.
 */
export const readTasting = (cwd: string): TastingFact => {
  const at = new Date();
  const path = storePath(cwd);
  if (!existsSync(path)) return { used: [], at };
  try {
    const version = eventStoreVersion(path);
    if (version < EVENT_STORE_VERSION) return { used: [], at, olderSchema: version };
    const store = openSqliteEventStore(path, { readOnly: true });
    try {
      const slowLoop = store.slowLoop();
      const events = store.eventsAfter(0).map(({ event }) => event);
      const broken = [...fold(events).batches.values()].flatMap(({ id, lane }) => {
        if (lane.kind !== 'stuck' || lane.reason.kind !== 'broken_project') return [];
        return [{ batchId: id, repo: lane.reason.repo, files: brokenNames(lane.reason) }];
      });
      return {
        used: modelsUsed(events),
        at,
        broken,
        remembered: rememberedByAgent(events),
        ...(slowLoop === undefined ? {} : { slowLoop }),
      };
    } finally {
      store.close();
    }
  } catch (error) {
    return { used: [], at, unreadable: messageOf(error) };
  }
};

/**
 * On Linux, whether AppArmor restricts unprivileged user namespaces, as
 * `sysctl kernel.apparmor_restrict_unprivileged_userns` reads it; undefined where the key is not
 * there or cannot be read.
 */
const restrictsUserns = (platform: NodeJS.Platform): boolean | undefined => {
  if (platform !== 'linux') return undefined;
  try {
    const value = readFileSync('/proc/sys/kernel/apparmor_restrict_unprivileged_userns', 'utf8');
    return value.trim() === '1';
  } catch {
    return undefined;
  }
};

/**
 * The facts doctor reports for the checkout `cwd`; they come through `exec` and `resolve`,
 * default the real runner and PATH, so a test gives fakes or a canned answer for gh's login, and
 * `denylist`, default the user's list, which a test never reads.
 */
export const doctorFromCheckout = (
  cwd: string,
  options?: Partial<Pick<DoctorShell, 'exec' | 'resolve' | 'denylist' | 'restrictsUserns' | 'env'>>,
): Promise<DoctorFacts> => {
  // The system map and the house-yeast rules read each clone with git alone, at its base.
  const clones: DoctorMapSources = {
    git: runGitWith(options?.exec),
    home: homedir(),
    cwd,
    readFile: (path) => (existsSync(path) ? readFileSync(path, 'utf8') : undefined),
    exists: existsSync,
  };
  return gatherDoctorFacts({
    ...(options?.env === undefined ? {} : { env: options.env }),
    exec: options?.exec ?? execProcess,
    resolve: options?.resolve ?? resolveExecutable,
    platform: process.platform,
    kernelRelease: release(),
    node: process.versions.node,
    execPath: process.execPath,
    cwd,
    readFile: clones.readFile,
    readBrewery: () => readBreweryFiles(cwd),
    systemMap: () => readDoctorMap(clones),
    houseYeast: () => readDoctorHouseYeast({ ...clones, files: readHouseYeast(cwd) }),
    tasting: () => readTasting(cwd),
    restrictsUserns: options?.restrictsUserns ?? (() => restrictsUserns(process.platform)),
    denylist:
      options?.denylist ??
      (() => readDenylist(process.env, homedir(), (path) => readFileSync(path, 'utf8'))),
  });
};
