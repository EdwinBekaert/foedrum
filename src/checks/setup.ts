// How a repository's setup and a check's command line run: killed before the attempt's deadline,
// in the brewers' environment without any agent's login. The sandbox is
// docs/design/checks/sandbox.md's.

import { AGENTS } from '../brewers/agents.ts';
import { buildBrewerEnv, type Env } from '../engine/brewer-env.ts';
import { checksRunUnsandboxed } from '../platform/check-sandbox.ts';
import { envNameKey } from '../platform/env.ts';
import type { ExecProcess, ExecResult } from '../platform/processes.ts';
import type { RepositorySetup } from '../schemas/brewery-config.ts';
import type { GravityReading } from '../schemas/events.ts';
import { durationMs } from '../schemas/primitives.ts';
import { commandLine, errorLineOf, type PlannedCheck, readingOf } from './gravity.ts';

/**
 * How long before the attempt's deadline a command line is killed: the process runner's grace
 * between SIGTERM and SIGKILL (2.5 s) and a supervisor tick (5 s), with room to spare.
 */
const KILL_MARGIN_MS = 10_000;

/**
 * A path a shell line names in double quotes alike in `/bin/sh` and cmd.exe: no character either
 * expands or ends the quote on, and a first one no tool reads as an option or a response file.
 */
export const SAFE_PATH = /^[A-Za-z0-9_.][A-Za-z0-9_.@+ /-]*$/;

/**
 * The login and settings of every kind of agent, in use or not: a check, which has the network on
 * native Windows, gets none of them, whatever base it is handed.
 */
const forAnAgent = (key: string): boolean =>
  AGENTS.some(
    ({ login }) =>
      login.names.includes(key) || login.prefixes.some((prefix) => key.startsWith(prefix)),
  );

/**
 * The environment of a check or a setup: nothing a brewer does not get, and no agent's login
 * either; by key, so a forced PATH replaces Path on Windows.
 */
export function checksEnv(env: { base: Env; forced: Env }, platform: NodeJS.Platform): Env {
  const key = envNameKey(platform);
  const base = Object.fromEntries(
    Object.entries(env.base).filter(([name]) => !forAnAgent(key(name))),
  );
  return buildBrewerEnv({ base, brewer: {}, forced: env.forced, platform });
}

/** Where and how long one command line runs. */
export interface LineRun {
  cwd: string;
  env: Env;
  /** The attempt's deadline: the line is killed `KILL_MARGIN_MS` before it. */
  deadlineAt: string;
  now: () => Date;
  signal: AbortSignal;
  /** Its own limit, when that is sooner than the deadline's. */
  timeoutMs?: number;
  /** A started app's settle time: the line is stopped then, and reads as a clean exit. */
  settleMs?: number | undefined;
  maxOutputBytes?: number | undefined;
}

/** What one command line's run ended with, and how long it took by `LineRun`'s clock. */
export type TimedRun = ExecResult & { durationMs: number };

/**
 * Runs one command line through the platform shell, on Windows in a Job Object, killed before the
 * attempt's deadline, at `timeoutMs` when that is sooner, or at the stop.
 */
export async function runLine(
  through: ExecProcess,
  command: string,
  run: LineRun,
): Promise<TimedRun> {
  const { cwd, env, deadlineAt, now, signal, timeoutMs = Infinity, settleMs, maxOutputBytes } = run;
  // Killed early enough that the reading is recorded before a tick expires the attempt and loses it.
  const start = now().getTime();
  const left = Date.parse(deadlineAt) - start;
  const result = await through(command, [], {
    cwd,
    env,
    timeoutMs: Math.max(1, Math.min(timeoutMs, left - KILL_MARGIN_MS)),
    signal,
    shell: true,
    jobObject: true,
    ...(settleMs === undefined ? {} : { settleMs }),
    ...(maxOutputBytes === undefined ? {} : { maxOutputBytes }),
  });
  // The engine's own work in the step, its time on the receipt.
  return { ...result, durationMs: Math.max(0, now().getTime() - start) };
}

/** A repository's setup as it runs on a platform. */
export interface SetupRun {
  /** Its command line for the platform. */
  command: string;
  /** Its own timeout. */
  timeoutMs: number;
  /** Whether no sandbox holds it: on native Windows. */
  unsandboxed: boolean;
}

/** The setup `found` as it runs on `platform`. */
export function setupRunOf(found: RepositorySetup, platform: NodeJS.Platform): SetupRun {
  return {
    command: commandLine(found.command, platform),
    timeoutMs: durationMs(found.timeout),
    unsandboxed: checksRunUnsandboxed(platform),
  };
}

/** What a run of a repository's afterRules ended with, saying whether no sandbox held it. */
export type AfterRulesEnd = TimedRun & { unsandboxed: boolean };

/**
 * Runs a repository's afterRules in the worktree `run.cwd`, as its setup runs: through the platform
 * shell in a Job Object, with the network, in the check sandbox where there is one.
 */
export async function runAfterRules(
  through: ExecProcess,
  afterRules: RepositorySetup,
  {
    platform,
    ...run
  }: Omit<LineRun, 'timeoutMs' | 'maxOutputBytes'> & { platform: NodeJS.Platform },
): Promise<AfterRulesEnd> {
  const { command, timeoutMs, unsandboxed } = setupRunOf(afterRules, platform);
  const result = await runLine(through, command, { ...run, timeoutMs });
  return { ...result, unsandboxed };
}

/** What one run of `check` read, saying so when no sandbox held it. */
export function readingOn(
  check: Extract<PlannedCheck, { kind: 'run' }>,
  result: TimedRun,
  unsandboxed: boolean,
): GravityReading {
  const read = readingOf(check, result);
  // The start rule: a started app that printed an error line did not start without errors.
  const errorLine =
    check.settleMs === undefined ? undefined : errorLineOf(result.stdout, result.stderr);
  const reading =
    read.result === 'exited' && read.exitCode === 0 && errorLine !== undefined
      ? { ...read, errorLine }
      : read;
  return unsandboxed && reading.result !== 'skipped'
    ? { ...reading, unsandboxed: true as const }
    : reading;
}

/**
 * The reading of a repository's setup, run in the worktree with the network, in the check sandbox
 * where there is one.
 */
export async function runSetup(
  through: ExecProcess,
  setup: SetupRun,
  run: Omit<LineRun, 'timeoutMs' | 'maxOutputBytes'>,
): Promise<GravityReading> {
  const check = { kind: 'run', setup: true, command: setup.command } as const;
  const result = await runLine(through, setup.command, { ...run, timeoutMs: setup.timeoutMs });
  return readingOn(check, result, setup.unsandboxed);
}
