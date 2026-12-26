// `foedrum barkeeper` on the real machine: the engineer's assistant in a claude session of its own
// (docs/design/humans/barkeeper.md).

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { effortOf, modelOf } from '../brewers/attempt-session.ts';
import {
  barkeeperArgs,
  barkeeperEnv,
  barkeeperSettings,
  barkeeperTools,
} from '../brewers/barkeeper-session.ts';
import { loadBrewery, readBreweryFiles } from '../engine/brewery-files.ts';
import { resolveExecutable } from '../platform/executables.ts';
import { openInNewWindow } from '../platform/new-window.ts';
import {
  type ExecProcess,
  type ForegroundProcess,
  foregroundProcess,
  type LaunchProcess,
  launchProcess,
  stopOnSignals,
} from '../platform/processes.ts';
import type { BreweryConfig } from '../schemas/brewery-config.ts';
import { agentOf, DEFAULT_AGENT } from '../schemas/models.ts';
import { openSessionFolder } from '../workspace/barkeeper-checkouts.ts';
import { runGitWith } from '../workspace/git.ts';
import { noSessionsOf, outsideSession, thisMachine } from './brew-main.ts';
import type { CliResult } from './run.ts';
import {
  attemptClone,
  baseRef,
  mergedModels,
  readBreweryConfig,
  workRootOfFiles,
} from './serve-config.ts';
import { listenWhileServing, type SignalSource } from './serve-shell.ts';

/** What of this machine the Barkeeper's session opens on, where a test gives fakes. */
export interface BarkeeperShell {
  platform: NodeJS.Platform;
  /** The person's home folder. */
  home: string;
  /** Whether standard input is a terminal claude can take. */
  tty: boolean;
  /** Runs claude with the terminal until the engineer ends it. */
  claude: ForegroundProcess;
  /** Where a hangup and an interrupt arrive. */
  signals: SignalSource;
  /** Writes one line to the terminal. */
  say: (line: string) => void;
  /** Starts the launcher of a new terminal window. */
  launch: LaunchProcess;
}

/** This process's terminal, signals and runners. */
export const thisShell = (): BarkeeperShell => ({
  platform: process.platform,
  home: homedir(),
  tty: process.stdin.isTTY === true,
  claude: foregroundProcess,
  signals: process,
  say: (line) => void process.stderr.write(`${line}\n`),
  launch: launchProcess,
});

export interface BarkeeperRun {
  env: Readonly<Record<string, string | undefined>>;
  /** Whether to open the session in a new window, as the plugin's skill does. */
  newWindow: boolean;
  exec?: ExecProcess;
  /** The file a command name runs; default the PATH of `env`. */
  resolve?: (name: string) => string | undefined;
  barkeeper?: Partial<BarkeeperShell>;
}

const TRUST =
  'foedrum barkeeper: Claude Code may ask whether you trust this folder, your Brewery; answering No ends the session';

const said = (exitCode: number, line: string): CliResult => ({
  exitCode,
  stdout: '',
  stderr: `foedrum barkeeper: ${line}\n`,
});

const openWindow = async (
  cwd: string,
  run: BarkeeperRun,
  shell: BarkeeperShell,
  resolve: (name: string) => string | undefined,
): Promise<CliResult> => {
  const { execPath, script } = thisMachine(run.env);
  const facts = {
    platform: shell.platform,
    env: outsideSession(run.env, shell.platform),
    find: resolve,
  };
  const line = { cwd, program: execPath, args: [script, 'barkeeper'] };
  const opened = await openInNewWindow(facts, line, shell.launch);
  if (opened.kind === 'opened') {
    const asked =
      'foedrum barkeeper: asked for a new window that runs foedrum barkeeper; if no window opened, run that command in a terminal';
    return { exitCode: 0, stdout: `${asked}\n`, stderr: '' };
  }
  return said(
    5,
    `no new window can open here (${opened.why}); run foedrum barkeeper in a terminal`,
  );
};

// The `barkeeper` key of foedrum.jsonc, then the Brewery's agent and the session's own defaults.
const modelAndEffort = (cwd: string, config: BreweryConfig, models: string | undefined) => {
  const problems: string[] = [];
  const agents = mergedModels(models, readBreweryFiles(cwd).defaults?.models, problems);
  if (agents === undefined) throw new Error(problems.join(' '));
  const name = config.barkeeper?.agent ?? config.agent ?? DEFAULT_AGENT;
  const agent = agentOf(agents, name);
  if (agent === undefined) {
    const defined = Object.keys(agents).sort().join(', ');
    throw new Error(`the agent "${name}" is not defined: models.jsonc defines ${defined}`);
  }
  const brewer = {
    name: 'barkeeper',
    model: config.barkeeper?.model ?? 'strong',
    effort: config.barkeeper?.effort ?? 'moderate',
  } as const;
  return {
    model: modelOf(agent, brewer),
    effort: effortOf(agent, brewer),
    agentSettings: agent.settings,
  };
};

/**
 * Runs `foedrum barkeeper` in the Brewery checkout `cwd`: the checkouts, claude in the foreground
 * until the engineer ends it, and the checkouts removed.
 */
export const barkeeperFromCheckout = async (cwd: string, run: BarkeeperRun): Promise<CliResult> => {
  const shell = { ...thisShell(), ...run.barkeeper };
  const resolve =
    run.resolve ?? ((name) => resolveExecutable(name, { env: run.env, platform: shell.platform }));
  if (run.newWindow) return openWindow(cwd, run, shell, resolve);
  const noSession = noSessionsOf(run.env, shell.platform, shell.tty);
  if (noSession !== undefined) {
    const why =
      noSession === 'claude-code'
        ? 'this is a Claude Code session, which keeps its terminal'
        : 'standard input is no terminal';
    return said(5, `${why}; run foedrum barkeeper in a terminal`);
  }

  const readText = (...path: string[]): string | undefined => {
    const file = join(cwd, ...path);
    return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  };
  const files = {
    config: readText('foedrum.jsonc'),
    local: readText('.foedrum', 'local.jsonc'),
  };
  const config = readBreweryConfig(files.config, cwd);
  const { model, effort, agentSettings } = modelAndEffort(cwd, config, readText('models.jsonc'));
  const workRoot = workRootOfFiles(files, shell.home);
  if (workRoot === undefined) {
    return said(1, 'name the Brewery in foedrum.jsonc and check .foedrum/local.jsonc');
  }
  const claude = resolve('claude');
  if (claude === undefined) return said(1, 'claude is not on the PATH');
  const instructions = loadBrewery(cwd)
    .catalog.brewers.filter(({ name }) => name === 'barkeeper')
    .map((brewer) => brewer.instructions.trim())
    .join('');
  const sources = Object.entries(config.repositories).map(([repo, repository]) => ({
    repo,
    clone: attemptClone(files, shell.home, repo),
    base: baseRef(repository),
  }));

  // Listened for from before the first checkout: with no listener a signal ends the process with
  // the checkouts left.
  const listening = listenWhileServing(shell.signals);
  try {
    const stopped = stopOnSignals(listening.listen);
    const folder = await openSessionFolder(runGitWith(run.exec), workRoot, sources);
    try {
      const checkouts = await folder.addCheckouts(stopped, (line) =>
        shell.say(`foedrum barkeeper: ${line}`),
      );
      if (stopped.aborted) return said(130, 'stopped before the session opened');
      const settingsFile = join(folder.path, 'settings.json');
      const webAccess = config.webAccess ?? true;
      const settings = barkeeperSettings({
        webAccess,
        checkouts: checkouts.map(({ path }) => path),
        agentSettings,
      });
      // The agent's settings may hold its login.
      writeFileSync(settingsFile, JSON.stringify(settings), { mode: 0o600 });
      const promptFile = join(folder.path, 'prompt.md');
      const listed = checkouts.map(({ repo, path }) => `- ${repo}: ${path}\n`).join('');
      writeFileSync(promptFile, `${instructions}\n\n## Checkouts\n\n${listed}`);
      shell.say(TRUST);
      const tools = barkeeperTools(webAccess);
      const args = barkeeperArgs({ model, effort, tools, settingsFile, promptFile });
      const exitCode = await shell.claude(claude, args, cwd, barkeeperEnv(run.env, shell.platform));
      return { exitCode, stdout: '', stderr: '' };
    } finally {
      await folder.remove();
    }
  } finally {
    listening.stop();
  }
};
