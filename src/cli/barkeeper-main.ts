// `foedrum barkeeper` on the real machine: the engineer's assistant in a claude session of its own
// (docs/design/humans/barkeeper.md).

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { effortOf, modelOf } from '../brewers/attempt-session.ts';
import { barkeeperEnv, barkeeperSettings, SHIPPED_DOCS } from '../brewers/barkeeper-session.ts';
import { barkeeperArgs, barkeeperTools } from '../brewers/claude/barkeeper.ts';
import { FOEDRUM_DEFAULTS, loadBrewery } from '../engine/brewery-files.ts';
import type { StoredEvent } from '../engine/event-store.ts';
import { emptyState, type State } from '../engine/fold.ts';
import { openSqliteEventStore } from '../engine/sqlite-event-store.ts';
import { createGitHubClient } from '../github/client.ts';
import { createGitHubReads } from '../github/reads.ts';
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
import { headsOf, openSessionFolder, SESSION_FOLDER } from '../workspace/barkeeper-checkouts.ts';
import { runGitWith } from '../workspace/git.ts';
import type { AgentChain } from './agent-chain.ts';
import { breweryAgents, chainOn, standingOf } from './agent-standing.ts';
import { startText } from './barkeeper-start.ts';
import { noSessionsOf, outsideSession, thisMachine } from './brew-main.ts';
import { done, failed } from './commands.ts';
import { type HeldRead, readHeldTickets } from './overview.ts';
import { oneLine, printable } from './printable.ts';
import type { CliResult } from './run.ts';
import {
  attemptClone,
  barkeeperChoice,
  barkeeperTurnedOff,
  baseRef,
  githubHostname,
  readBreweryConfig,
  storePath,
  workRootOfFiles,
} from './serve-config.ts';
import { listenWhileServing, type SignalSource } from './serve-shell.ts';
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
  ...failed('barkeeper', line),
  exitCode,
});

const stoppedBeforeOpen = (): CliResult => said(130, 'stopped before the session opened');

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
    return done(`${asked}\n`);
  }
  return said(
    5,
    `no new window can open here (${opened.why}); run foedrum barkeeper in a terminal`,
  );
};

/**
 * The agents and what the session asks of them; throws before any process starts when its agent is
 * not defined or lacks the level or the effort.
 */
const asksFor = (cwd: string, config: BreweryConfig, models: string | undefined) => {
  const agents = breweryAgents(cwd, models);
  const { agent: name, brewer } = barkeeperChoice(config);
  const agent = agentOf(agents, name);
  if (agent === undefined) throw new Error(undefinedAgent(agents, name));
  modelOf(agent, brewer);
  effortOf(agent, brewer);
  return { agents, name, brewer };
};

/**
 * What the session runs as: the first agent of the asked one's backup chain that can serve it. With
 * none, the asked one, whose program says itself what is wrong.
 */
const sessionOn = async (
  chain: AgentChain,
  { agents, name, brewer }: ReturnType<typeof asksFor>,
) => {
  const picked = await chain({
    asked: name,
    agents,
    model: ({ models, efforts }) =>
      efforts[brewer.effort] === undefined ? undefined : models[brewer.model],
  });
  const agent = agentOf(agents, picked.agent ?? name) as Agent;
  return {
    model: modelOf(agent, brewer),
    effort: effortOf(agent, brewer),
    agentSettings: agent.settings,
  };
};

// Before it, a call the session's hook fails on goes on to the permission rules
// (docs/design/humans/barkeeper.md, Limits).
const CLAUDE_NEEDED = [2, 1, 295] as const;
const VERSION_TIMEOUT_MS = 10_000;
// The session waits for the held tickets, so the whole read of them has one limit: gh's own is per
// request, and there are as many requests as pages and held tickets.
const HELD_READ_MS = 60_000;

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

/** Why the session cannot open on the `claude` found, or undefined when it can. */
const claudeRefusal = async (
  claude: string,
  options: ExecOptions,
  exec: ExecProcess,
): Promise<string | undefined> => {
  const run = await exec(claude, ['--version'], options);
  const found = printedVersion({ exitCode: run.exitCode, output: run.stdout });
  const needed = CLAUDE_NEEDED.join('.');
  if (found === undefined) {
    return `claude --version gave no version${whyNoVersion(run)}, and foedrum barkeeper needs ${needed} or later`;
  }
  if (!isBefore(found, CLAUDE_NEEDED)) return undefined;
  return `claude ${found} is older than ${needed}, which foedrum barkeeper needs; update Claude Code`;
};

/** The held tickets of the Brewery `config` names, read with gh until `signal` stops it. */
const heldTicketsOf = (
  cwd: string,
  config: BreweryConfig,
  signal: AbortSignal,
  exec: ExecProcess = execProcess,
): Promise<HeldRead> => {
  const client = createGitHubClient({
    exec: (file, args, options) =>
      exec(file, args, { ...options, signal: options.signal ?? signal }),
    hostname: githubHostname(config),
    cwd,
  });
  return readHeldTickets({
    config: () => config,
    queue: () => ({ tracker: githubTargetTracker(createGitHubReads(client)) }),
  });
};

/** The Brewery's event log and the state it folds to; a Brewery with no store yet holds nothing. */
const readLog = async (cwd: string): Promise<{ events: StoredEvent[]; state: State }> => {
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
  const shell = { ...thisShell(), ...run.barkeeper };
  const resolve =
    run.resolve ?? ((name) => resolveExecutable(name, { env: run.env, platform: shell.platform }));
  if (run.newWindow) return openWindow(cwd, run, shell, resolve);
  const noSession = noSessionsOf(run.env, shell.platform, shell.tty);
  if (noSession !== undefined) {
    // Keyed by the reason, so a new one does not compile without its words.
    const why: Record<typeof noSession, string> = {
      'no-terminal': 'standard input is no terminal',
      'claude-code': 'this is a Claude Code session, which keeps its terminal',
    };
    return said(5, `${why[noSession]}; run foedrum barkeeper in a terminal`);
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
  if (barkeeperTurnedOff(config)) {
    return said(
      1,
      'foedrum.jsonc: turnedOff names the brewer barkeeper, so no session opens; take it out of turnedOff to open one',
    );
  }
  const asks = asksFor(cwd, config, readText('models.jsonc'));
  const workRoot = workRootOfFiles(files, shell.home);
  if (workRoot === undefined) {
    return said(1, 'name the Brewery in foedrum.jsonc and check .foedrum/local.jsonc');
  }
  const claude = resolve('claude');
  if (claude === undefined) return said(1, 'claude is not on the PATH');
  const env = barkeeperEnv(run.env, shell.platform);
  const { catalog } = loadBrewery(cwd);
  const instructions = catalog.brewers
    .filter(({ name }) => name === 'barkeeper')
    .map((brewer) => brewer.instructions.trim())
    .join('');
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
  const sources = Object.entries(config.repositories).map(([repo, repository]) => ({
    repo,
    clone: attemptClone(files, shell.home, repo),
    base: baseRef(repository),
  }));

  // Listened for from before the first process starts: with no listener a signal ends this one,
  // leaving claude's version read running or the checkouts on disk.
  const listening = listenWhileServing(shell.signals);
  try {
    const stopped = stopOnSignals(listening.listen);
    const options = { cwd, env, timeoutMs: VERSION_TIMEOUT_MS, signal: stopped };
    const refusal = await claudeRefusal(claude, options, run.exec ?? execProcess);
    if (stopped.aborted) return stoppedBeforeOpen();
    if (refusal !== undefined) return said(1, refusal);
    const folder = await openSessionFolder(runGitWith(run.exec), workRoot, sources);
    try {
      const checkouts = await folder.addCheckouts(stopped, (line) =>
        shell.say(`foedrum barkeeper: ${line}`),
      );
      if (stopped.aborted) return stoppedBeforeOpen();
      log = (await readLog(cwd)).events;
      const { model, effort, agentSettings } = await sessionOn(chain, asks);
      const settingsFile = join(folder.path, 'settings.json');
      const webAccess = config.webAccess ?? true;
      // A Brewery with no log has opened no pull request whose head could be checked out.
      const heads = existsSync(storePath(cwd)) ? [headsOf(folder.path)] : [];
      const settings = barkeeperSettings({
        webAccess,
        checkouts: [...checkouts.map(({ path }) => path), ...heads],
        agentSettings,
      });
      // The agent's settings may hold its login.
      writeFileSync(settingsFile, JSON.stringify(settings), { mode: 0o600 });
      const promptFile = join(folder.path, 'prompt.md');
      const listed = checkouts.map(({ repo, path }) => `- ${repo}: ${path}\n`).join('');
      const guide = readFileSync(join(FOEDRUM_DEFAULTS, 'barkeeper', 'guide.md'), 'utf8');
      shell.say('foedrum barkeeper: reading the held tickets from GitHub');
      const tickets = await heldTicketsOf(
        cwd,
        config,
        AbortSignal.any([stopped, shell.deadline(HELD_READ_MS)]),
        run.exec,
      );
      const sections = [
        instructions,
        guide.trim(),
        `## Shipped docs\n\nThe folder ${SHIPPED_DOCS} holds Foedrum's design pages, its glossary and its architecture page.`,
        `## Checkouts\n\n${listed}`,
      ];
      // Read last, so it is as fresh as claude's start.
      const { events, state } = await readLog(cwd);
      log = events;
      const standing = await standingOf(
        chain,
        { config, agents: asks.agents },
        catalog.stepLevels,
        events,
        true,
      );
      sections.push(startText(events, state, tickets, standing));
      // A signal during the read of GitHub or of a long log only aborts `stopped`.
      if (stopped.aborted) return stoppedBeforeOpen();
      writeFileSync(promptFile, `${sections.join('\n\n')}\n`);
      shell.say(TRUST);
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
