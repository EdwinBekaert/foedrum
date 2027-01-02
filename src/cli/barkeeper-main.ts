// `foedrum barkeeper` on the real machine: the engineer's assistant in a claude session of its own
// (docs/design/humans/barkeeper.md).

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { effortOf, modelOf } from '../brewers/attempt-session.ts';
import { barkeeperEnv, barkeeperSettings, SHIPPED_DOCS } from '../brewers/barkeeper-session.ts';
import { claudeAgent } from '../brewers/claude/agent.ts';
import { barkeeperArgs, barkeeperTools } from '../brewers/claude/barkeeper.ts';
import { FOEDRUM_DEFAULTS, loadBrewery } from '../engine/brewery-files.ts';
import type { StoredEvent } from '../engine/event-store.ts';
import { emptyState, type State } from '../engine/fold.ts';
import type { BrewerOnStep } from '../engine/recipe-files.ts';
import { openSqliteEventStore } from '../engine/sqlite-event-store.ts';
import { createGitHubClient, type GitHubClient } from '../github/client.ts';
import { createGitHubReads } from '../github/reads.ts';
import { githubTalkDesk } from '../github/talk-desk.ts';
import { githubTargetTracker } from '../github/tracker.ts';
import { resolveExecutable } from '../platform/executables.ts';
import { openInNewWindow } from '../platform/new-window.ts';
import {
  type ExecOptions,
  type ExecProcess,
  type ExecResult,
  execProcess,
  type ForegroundProcess,
  foregroundProcess,
  type LaunchProcess,
  launchProcess,
  stopOnSignals,
  whyKilled,
} from '../platform/processes.ts';
import { isBefore, printedVersion } from '../platform/tool-versions.ts';
import type { BreweryConfig } from '../schemas/brewery-config.ts';
import { type Agent, agentOf, undefinedAgent } from '../schemas/models.ts';
import {
  type Checkout,
  headsOf,
  openSessionFolder,
  SESSION_FOLDER,
} from '../workspace/barkeeper-checkouts.ts';
import { runGitWith } from '../workspace/git.ts';
import type { AgentChain } from './agent-chain.ts';
import { breweryAgents, chainOn, standingOf } from './agent-standing.ts';
import { startText } from './barkeeper-start.ts';
import { noSessionsOf, outsideSession, thisMachine } from './brew-main.ts';
import { done, failed } from './command-parts.ts';
import { type HeldRead, readHeldTickets } from './overview.ts';
import { oneLine, printable } from './printable.ts';
import type { CliResult } from './run.ts';
import {
  attemptClone,
  barkeeperChoice,
  barkeeperModel,
  barkeeperTurnedOff,
  baseRef,
  githubHostname,
  readBreweryConfig,
  storePath,
  workRootOfFiles,
} from './serve-config.ts';
import { listenWhileServing, type SignalSource } from './serve-shell.ts';
import { readTalks } from './talk-commands.ts';
import { readFolded } from './wait-mark.ts';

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
  /** A signal that aborts once `ms` have passed. */
  deadline: (ms: number) => AbortSignal;
  /** Resolves once `ms` have passed: a helper waits with it for one of the others to end. */
  sleep: (ms: number) => Promise<void>;
  /** The time in milliseconds on a clock that is never set back: a helper's deadline reads it. */
  now: () => number;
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
  deadline: (ms) => AbortSignal.timeout(ms),
  sleep: (ms) => new Promise((resolve) => void setTimeout(resolve, ms)),
  now: () => performance.now(),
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

/** Why a session has no work root for its folder. */
export const NO_WORK_ROOT = 'name the Brewery in foedrum.jsonc and check .foedrum/local.jsonc';
export const NO_CLAUDE = 'claude is not on the PATH';

/** What Claude Code may ask as a session of `foedrum <command>` opens. */
export const trust = (command: string): string =>
  `foedrum ${command}: Claude Code may ask whether you trust this folder, your Brewery; answering No ends the session`;

/** `foedrum <command>` ending with `exitCode` and `line`. */
export const said = (command: string, exitCode: number, line: string): CliResult => ({
  ...failed(command, line),
  exitCode,
});

/** What of this machine a session of `run` opens on, and where it finds a program. */
export const shellOf = (run: Omit<BarkeeperRun, 'newWindow'>) => {
  const shell = { ...thisShell(), ...run.barkeeper };
  const resolve =
    run.resolve ?? ((name) => resolveExecutable(name, { env: run.env, platform: shell.platform }));
  return { shell, resolve };
};

/** Asks for a new window that runs `foedrum <words>`, the first of which is its command. */
export const openWindow = async (
  cwd: string,
  run: BarkeeperRun,
  words: [string, ...string[]],
): Promise<CliResult> => {
  const { shell, resolve } = shellOf(run);
  const { execPath, script } = thisMachine(run.env);
  const facts = {
    platform: shell.platform,
    env: outsideSession(run.env, shell.platform),
    find: resolve,
  };
  const line = { cwd, program: execPath, args: [script, ...words] };
  const opened = await openInNewWindow(facts, line, shell.launch);
  const typed = `foedrum ${words.join(' ')}`;
  if (opened.kind === 'opened') {
    const asked = `foedrum ${words[0]}: asked for a new window that runs ${typed}; if no window opened, run that command in a terminal`;
    return done(`${asked}\n`);
  }
  return said(
    words[0],
    5,
    `no new window can open here (${opened.why}); run ${typed} in a terminal`,
  );
};

/** Why `foedrum <words>` opens no session in this terminal, as a result; undefined when it can. */
export const noTerminal = (
  run: BarkeeperRun,
  words: [string, ...string[]],
): CliResult | undefined => {
  const { shell } = shellOf(run);
  const noSession = noSessionsOf(run.env, shell.platform, shell.tty);
  if (noSession === undefined) return undefined;
  // Keyed by the reason, so a new one does not compile without its words.
  const why: Record<typeof noSession, string> = {
    'no-terminal': 'standard input is no terminal',
    'claude-code': 'this is a Claude Code session, which keeps its terminal',
  };
  return said(words[0], 5, `${why[noSession]}; run foedrum ${words.join(' ')} in a terminal`);
};

/** Reads a file of the Brewery checkout `cwd`, and the two that configure a session. */
export const sessionFiles = (cwd: string) => {
  const readText = (...path: string[]): string | undefined => {
    const file = join(cwd, ...path);
    return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  };
  const files = {
    config: readText('foedrum.jsonc'),
    local: readText('.foedrum', 'local.jsonc'),
  };
  return { readText, files };
};

/** The prompt of the Brewery's brewer `name`. */
export const instructionsOf = (cwd: string, name: string): string =>
  loadBrewery(cwd)
    .catalog.brewers.filter((each) => each.name === name)
    .map((brewer) => brewer.instructions.trim())
    .join('');

/** What a session's checkouts of the configured repositories are made from. */
export const repositorySources = (
  config: BreweryConfig,
  files: ReturnType<typeof sessionFiles>['files'],
  home: string,
) =>
  Object.entries(config.repositories).map(([repo, repository]) => ({
    repo,
    clone: attemptClone(files, home, repo),
    base: baseRef(repository),
  }));

/** The prompt's section that names `checkouts`. */
export const checkoutSection = (checkouts: readonly Checkout[]): string =>
  `## Checkouts\n\n${checkouts.map(({ repo, path }) => `- ${repo}: ${path}\n`).join('')}`;

/** Writes claude's `settings` into the session's `folder` and gives the file. */
export const writeSettings = (folder: string, settings: object): string => {
  const file = join(folder, 'settings.json');
  // The agent's settings may hold its login.
  writeFileSync(file, JSON.stringify(settings), { mode: 0o600 });
  return file;
};

/** `foedrum <command>` stopped by a signal before claude started. */
export const stoppedBeforeOpen = (command: string): CliResult =>
  said(command, 130, 'stopped before the session opened');

/**
 * The agents and what the session asks of them, with what the asked agent gives; throws before any
 * process starts when that agent is not defined or lacks the level or the effort.
 */
export const modelAndEffort = (
  cwd: string,
  config: BreweryConfig,
  models: string | undefined,
  // Whose level and effort are asked, of the Barkeeper's agent.
  asked?: Pick<BrewerOnStep, 'name' | 'model' | 'effort'>,
) => {
  const agents = breweryAgents(cwd, models);
  const { agent: name, brewer: own } = barkeeperChoice(config);
  const brewer = asked ?? own;
  const agent = agentOf(agents, name);
  if (agent === undefined) throw new Error(undefinedAgent(agents, name));
  const model = modelOf(agent, brewer);
  const effort = effortOf(agent, brewer);
  return { agents, name, brewer, model, effort, agentSettings: agent.settings };
};

/**
 * What the session runs as: the first agent of the asked one's backup chain that can serve it. With
 * none, the asked one, whose program says itself what is wrong.
 */
const sessionOn = async (
  chain: AgentChain,
  { agents, name, brewer }: ReturnType<typeof modelAndEffort>,
) => {
  const picked = await chain({ asked: name, agents, model: barkeeperModel(brewer) });
  const agent = agentOf(agents, picked.agent ?? name) as Agent;
  return {
    model: modelOf(agent, brewer),
    effort: effortOf(agent, brewer),
    agentSettings: agent.settings,
  };
};

const VERSION_TIMEOUT_MS = 10_000;
// The session waits for the held tickets, so the whole read of them has one limit: gh's own is per
// request, and there are as many requests as pages and held tickets.
export const HELD_READ_MS = 60_000;

/** How a `claude --version` that gave no version went wrong; empty where it ended well. */
const whyNoVersion = ({ killed, exitCode, signal, stderr }: ExecResult): string => {
  const stopped = whyKilled(killed, VERSION_TIMEOUT_MS);
  if (stopped !== undefined) return ` (${stopped})`;
  if (exitCode === 0) return '';
  const parts = [
    signal === undefined ? '' : `ended by ${signal}`,
    exitCode === null ? '' : `exit code ${exitCode}`,
    oneLine(printable(stderr.trim())),
  ];
  return ` (${parts.filter((part) => part !== '').join(': ')})`;
};

/** Why a session of `foedrum <command>` cannot open on the `claude` found, if it cannot. */
export const claudeRefusal = async (
  claude: string,
  options: ExecOptions,
  command: string,
  exec: ExecProcess = execProcess,
): Promise<string | undefined> => {
  const run = await exec(claude, ['--version'], { ...options, timeoutMs: VERSION_TIMEOUT_MS });
  const found = printedVersion({ exitCode: run.exitCode, output: run.stdout });
  const { neededVersion } = claudeAgent;
  const needed = neededVersion.join('.');
  if (found === undefined) {
    return `claude --version gave no version${whyNoVersion(run)}, and foedrum ${command} needs ${needed} or later`;
  }
  if (!isBefore(found, neededVersion)) return undefined;
  return `claude ${found} is older than ${needed}, which foedrum ${command} needs; update Claude Code`;
};

/** gh's client as a session reads GitHub with it before it opens, until `signal` stops it. */
export const sessionClient = (
  cwd: string,
  config: BreweryConfig,
  signal: AbortSignal,
  exec: ExecProcess = execProcess,
) =>
  createGitHubClient({
    exec: (file, args, options) =>
      exec(file, args, { ...options, signal: options.signal ?? signal }),
    hostname: githubHostname(config),
    cwd,
  });

/** The held tickets of the Brewery `config` names. */
const heldTicketsOf = (config: BreweryConfig, client: GitHubClient): Promise<HeldRead> =>
  readHeldTickets({
    config: () => config,
    queue: () => ({ tracker: githubTargetTracker(createGitHubReads(client)) }),
  });

/** What the Brewery's event log holds; one with no store yet holds nothing. */
export const logOf = async (cwd: string): Promise<{ events: StoredEvent[]; state: State }> => {
  const path = storePath(cwd);
  if (!existsSync(path)) return { events: [], state: emptyState };
  // Closed before claude opens, whose commands write to it.
  const store = openSqliteEventStore(path, { readOnly: true });
  try {
    return await readFolded(undefined, store);
  } finally {
    store.close();
  }
};

/**
 * Runs `foedrum barkeeper` in the Brewery checkout `cwd`: the checkouts, claude in the foreground
 * until the engineer ends it, and the checkouts removed.
 */
export const barkeeperFromCheckout = async (cwd: string, run: BarkeeperRun): Promise<CliResult> => {
  const { shell, resolve } = shellOf(run);
  if (run.newWindow) return openWindow(cwd, run, ['barkeeper']);
  const refused = noTerminal(run, ['barkeeper']);
  if (refused !== undefined) return refused;
  const ends = (exitCode: number, line: string) => said('barkeeper', exitCode, line);

  const { readText, files } = sessionFiles(cwd);
  const config = readBreweryConfig(files.config, cwd);
  if (barkeeperTurnedOff(config)) {
    return ends(
      1,
      'foedrum.jsonc: turnedOff names the brewer barkeeper, so no session opens; take it out of turnedOff to open one',
    );
  }
  const asks = modelAndEffort(cwd, config, readText('models.jsonc'));
  const workRoot = workRootOfFiles(files, shell.home);
  if (workRoot === undefined) return ends(1, NO_WORK_ROOT);
  const claude = resolve('claude');
  if (claude === undefined) return ends(1, NO_CLAUDE);
  const env = barkeeperEnv(run.env, shell.platform);
  const { catalog } = loadBrewery(cwd);
  const instructions = instructionsOf(cwd, 'barkeeper');
  // One chain for the pick and the start text, so claude is asked once for both. Its events are
  // those read last.
  let log: readonly StoredEvent[] = [];
  const machine = {
    cwd,
    env: run.env,
    platform: shell.platform,
    exec: run.exec ?? execProcess,
    resolve,
    clock: () => new Date(),
  };
  const chain = chainOn(machine, workRoot, () => log);
  const sources = repositorySources(config, files, shell.home);

  // Listened for from before the first process starts: with no listener a signal ends this one,
  // leaving claude's version read running or the checkouts on disk.
  const listening = listenWhileServing(shell.signals);
  try {
    const stopped = stopOnSignals(listening.listen);
    const options = { cwd, env, signal: stopped };
    const refusal = await claudeRefusal(claude, options, 'barkeeper', run.exec);
    if (stopped.aborted) return stoppedBeforeOpen('barkeeper');
    if (refusal !== undefined) return ends(1, refusal);
    const folder = await openSessionFolder(runGitWith(run.exec), workRoot, sources);
    try {
      const checkouts = await folder.addCheckouts(stopped, (line) =>
        shell.say(`foedrum barkeeper: ${line}`),
      );
      if (stopped.aborted) return stoppedBeforeOpen('barkeeper');
      log = (await logOf(cwd)).events;
      const { model, effort, agentSettings } = await sessionOn(chain, asks);
      const webAccess = config.webAccess ?? true;
      // A Brewery with no log has opened no pull request whose head could be checked out.
      const heads = existsSync(storePath(cwd)) ? [headsOf(folder.path)] : [];
      const settings = barkeeperSettings({
        webAccess,
        checkouts: [...checkouts.map(({ path }) => path), ...heads],
        agentSettings,
      });
      const settingsFile = writeSettings(folder.path, settings);
      const promptFile = join(folder.path, 'prompt.md');
      const guide = readFileSync(join(FOEDRUM_DEFAULTS, 'barkeeper', 'guide.md'), 'utf8');
      shell.say('foedrum barkeeper: reading the held tickets from GitHub');
      const until = AbortSignal.any([stopped, shell.deadline(HELD_READ_MS)]);
      const client = sessionClient(cwd, config, until, run.exec);
      const tickets = await heldTicketsOf(config, client);
      // Read after the held tickets. The talks need its not nows, so what stops while GitHub is
      // read for them is not in the start text.
      const { events, state } = await logOf(cwd);
      const talks = await readTalks(state, githubTalkDesk(client), config);
      log = events;
      const standing = await standingOf(
        chain,
        { config, agents: asks.agents },
        catalog.stepLevels,
        events,
        true,
      );
      const sections = [
        instructions,
        guide.trim(),
        `## Shipped docs\n\nThe folder ${SHIPPED_DOCS} holds Foedrum's design pages, its glossary and its architecture page.`,
        checkoutSection(checkouts),
        startText(events, state, tickets, talks, standing),
      ];
      // A signal during the read of GitHub or of a long log only aborts `stopped`.
      if (stopped.aborted) return stoppedBeforeOpen('barkeeper');
      writeFileSync(promptFile, `${sections.join('\n\n')}\n`);
      shell.say(trust('barkeeper'));
      const tools = barkeeperTools(webAccess);
      const args = barkeeperArgs({ model, effort, tools, settingsFile, promptFile });
      // Says to `foedrum checkout`, run inside, which session's folder it adds to.
      const inside = { ...env, [SESSION_FOLDER]: folder.path };
      const exitCode = await shell.claude(claude, args, cwd, inside);
      return { exitCode, stdout: '', stderr: '' };
    } finally {
      await folder.remove();
    }
  } finally {
    listening.stop();
  }
};
