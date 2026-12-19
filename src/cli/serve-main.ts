// `foedrum serve` on the real machine: reads the Brewery's files in the working
// directory, asks doctor for claude and the isolation level, and runs the Cellar (serve.ts) on
// the real machine (serve-shell.ts) with the real git until a stop signal. main.ts runs it; the
// tests call it with a fake or canned runner and PATH lookup.

import { existsSync, readFileSync } from 'node:fs';
import { homedir, release } from 'node:os';
import { join } from 'node:path';
import { readBreweryFiles, readHouseYeast, readTestMaps } from '../engine/brewery-files.ts';
import { resolveExecutable } from '../platform/executables.ts';
import { awakeMechanism } from '../platform/keep-awake.ts';
import { type ExecProcess, execProcess } from '../platform/processes.ts';
import { runGit } from '../workspace/git.ts';
import { diagnose, githubHostOfConfig } from './doctor.ts';
import { type DoctorShell, gatherDoctorFacts } from './doctor-facts.ts';
import { foedrumVersion } from './foedrum-version.ts';
import { liveLinesTerminal, separated, type TerminalStream, tmuxHintOf } from './live-terminal.ts';
import type { CliResult } from './run.ts';
import { runServe } from './serve.ts';
import {
  type ServeInputs,
  type ServeSetup,
  type ServeSetupResult,
  serveSetup,
  setupFileProblems,
} from './serve-config.ts';
import { openServeLog, type ServeLogOptions } from './serve-log.ts';
import {
  listenWhileServing,
  type ServeShellOptions,
  type SignalSource,
  serveShell,
} from './serve-shell.ts';

const readIfThere = (path: string): string | undefined =>
  existsSync(path) ? readFileSync(path, 'utf8') : undefined;

/** How serve and brew find their starting facts: default the real runner and PATH. */
export type StartOptions = Partial<Pick<DoctorShell, 'exec' | 'resolve'>>;

/** The text of the Brewery's files in the checkout `cwd`, as serve's setup reads them. */
const setupFilesIn = (cwd: string): ServeInputs['files'] => ({
  config: readIfThere(join(cwd, 'foedrum.jsonc')),
  local: readIfThere(join(cwd, '.foedrum', 'local.jsonc')),
  models: readIfThere(join(cwd, 'models.jsonc')),
  brewery: readBreweryFiles(cwd),
  houseYeast: readHouseYeast(cwd),
  testMaps: readTestMaps(cwd),
});

/**
 * The problems of the Brewery's own files in the checkout `cwd`, as serve's setup finds them, and
 * none of this machine's: `foedrum recipe` and `foedrum order` refuse by them before they record
 * anything, with no gh login needed.
 */
export const setupProblemsIn = (cwd: string): string[] =>
  setupFileProblems({ root: cwd, files: setupFilesIn(cwd) });

/**
 * Serve's setup of the Brewery checkout `cwd`, or its problems. Its starting
 * facts, gh's login among them, come through `exec` and `resolve`, default the real runner and
 * PATH; a test gives fakes.
 */
export const serveSetupIn = async (
  cwd: string,
  options?: StartOptions,
): Promise<ServeSetupResult> => {
  const { exec = execProcess, resolve = resolveExecutable } = options ?? {};
  const files = setupFilesIn(cwd);
  // Doctor's tools, isolation and gh's login only: serve reads and checks the Brewery's files
  // itself, and refuses on a required problem, such as no gh login for its host.
  const facts = await gatherDoctorFacts({
    exec,
    resolve,
    platform: process.platform,
    kernelRelease: release(),
    node: process.versions.node,
    execPath: process.execPath,
    cwd,
    githubHost: githubHostOfConfig(files.config),
  });
  return serveSetup({
    root: cwd,
    home: homedir(),
    platform: process.platform,
    env: process.env,
    files,
    diagnosis: diagnose(facts),
  });
};

/**
 * What `foedrum <command>` sets up from the Brewery checkout `cwd`, as serve does, or its refusal
 * with one line per problem.
 */
export const readServeSetup = async (
  cwd: string,
  command: string,
  options?: StartOptions,
): Promise<{ kind: 'ready'; setup: ServeSetup } | { kind: 'refused'; result: CliResult }> => {
  const ready = await serveSetupIn(cwd, options);
  if (ready.kind === 'ready') return ready;
  const stderr = ready.problems.map((problem) => `foedrum ${command}: ${problem}\n`).join('');
  return { kind: 'refused', result: { exitCode: 1, stdout: '', stderr } };
};

/**
 * This machine's way to stay awake while an attempt runs, found through `resolve`, and this
 * process for the helper to watch.
 */
export const thisMachineAwake = (
  options?: StartOptions,
): NonNullable<ServeShellOptions['keepAwake']> => {
  const { resolve = resolveExecutable } = options ?? {};
  const mechanism = awakeMechanism({
    platform: process.platform,
    resolve,
    env: process.env,
    exists: existsSync,
  });
  return { mechanism, pid: process.pid };
};

/**
 * Runs the Cellar in the Brewery checkout `cwd` until Ctrl+C. Its starting facts, gh's login among
 * them, come through `exec` and `resolve`, default the real runner and PATH; a test gives fakes.
 */
export const serveFromCheckout = async (
  cwd: string,
  options?: StartOptions,
): Promise<CliResult> => {
  const ready = await readServeSetup(cwd, 'serve', options);
  if (ready.kind === 'refused') return ready.result;
  return serveReady(ready.setup, cwd, options, process, runServe);
};

/** The process serve runs in: its standard output and environment, and the signals it hears. */
export interface ServeHost extends SignalSource {
  stdout: TerminalStream;
  env: Readonly<Record<string, string | undefined>>;
}

/** How long the one read of tmux's prefix may take before serve takes the default. */
const TMUX_READ_MS = 2000;

/** The separator's hint for the prefix tmux reports, or for tmux's default when it does not say. */
const tmuxHintIn = async (exec: ExecProcess, cwd: string): Promise<string> => {
  const read = await exec('tmux', ['show', '-gv', 'prefix'], {
    cwd,
    timeoutMs: TMUX_READ_MS,
  }).catch(() => undefined);
  return tmuxHintOf(read?.exitCode === 0 ? read.stdout : '');
};

/**
 * Runs the Cellar of `setup` with `run` over `host` until a stop signal. The stop signals are
 * listened for while serve runs, and no longer once it returns. Inside tmux (`TMUX` set) the live
 * lines' separator carries how to stop serve and how to leave it running, with tmux's prefix read
 * once, here.
 */
export const serveReady = async (
  setup: ServeSetup,
  cwd: string,
  options: StartOptions | undefined,
  host: ServeHost,
  run: typeof runServe,
  log?: Partial<Pick<ServeLogOptions, 'clock' | 'version'>>,
): Promise<CliResult> => {
  const listening = listenWhileServing(host);
  try {
    // Live lines only where standard output is a terminal that takes them, under a separator; on
    // one, every lasting line, the state branch's too, goes above them.
    const terminal = liveLinesTerminal(host.stdout, host.env);
    const { exec = execProcess } = options ?? {};
    const hint = terminal && host.env.TMUX ? await tmuxHintIn(exec, cwd) : undefined;
    const liveLines = terminal && separated(terminal, hint);
    const print = liveLines?.print ?? ((line: string) => host.stdout.write(`${line}\n`));
    const serveLog = openServeLog({
      checkout: cwd,
      clock: () => new Date(),
      version: foedrumVersion(),
      ...log,
    });
    const shell = serveShell(setup, {
      root: cwd,
      git: runGit,
      out: (line, logged = line) => {
        print(line);
        serveLog.write(logged);
      },
      listen: listening.listen,
      keepAwake: thisMachineAwake(options),
    });
    return {
      exitCode: await run(setup, liveLines === undefined ? shell : { ...shell, liveLines }),
      stdout: '',
      stderr: '',
    };
  } finally {
    listening.stop();
  }
};
