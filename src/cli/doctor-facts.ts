// `foedrum doctor`, the shell: finds each tool through PATH and asks it for its version through
// the process runner, and asks gh for its login and git for its credential helpers. doctor.ts
// decides what the answers mean.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { programOf } from '../brewers/agents.ts';
import { claudeAgent } from '../brewers/claude/agent.ts';
import { CLAUDE_LOGIN } from '../brewers/claude/login.ts';
import { brewerBaseEnv } from '../engine/brewer-env.ts';
import type { BreweryFiles } from '../engine/recipe-files.ts';
import { namesDnsHost, pastaUpstream } from '../platform/check-sandbox.ts';
import type { DenylistState } from '../platform/denylist.ts';
import { envNameKey, withoutGitHubTokens } from '../platform/env.ts';
import { messageOf } from '../platform/errors.ts';
import { awakeMechanism } from '../platform/keep-awake.ts';
import { type ExecProcess, whyKilled } from '../platform/processes.ts';
import { LocalConfig } from '../schemas/local-config.ts';
import { readJsonc } from '../schemas/read.ts';
import { agentAsksLogin, agentKindsInUse } from './agent-in-use.ts';
import {
  type CommandRun,
  type DenylistFact,
  type DoctorFacts,
  githubHostOfConfig,
  type TastingFact,
  type ToolName,
  type ToolRun,
} from './doctor.ts';
import type { DoctorHouseYeast } from './doctor-house-yeast.ts';
import type { DoctorMapRepository } from './doctor-map.ts';

// How each tool reports its version; socat has no --version.
const VERSION_ARGS: Readonly<Record<ToolName, readonly string[]>> = {
  npm: ['--version'],
  git: ['--version'],
  gh: ['--version'],
  claude: ['--version'],
  bwrap: ['--version'],
  socat: ['-V'],
  pasta: ['--version'],
  slirp4netns: ['--version'],
  'agent-browser': ['--version'],
};

// A version command answers at once; one that hangs must not hold doctor up.
const VERSION_TIMEOUT_MS = 10_000;

export interface DoctorShell {
  exec: ExecProcess;
  /** The file a command name runs, or `undefined` when it is not on PATH. */
  resolve: (name: string) => string | undefined;
  platform: NodeJS.Platform;
  kernelRelease: string;
  node: string;
  /** `process.execPath`: the program doctor holds in a Job Object to see that it can. */
  execPath: string;
  cwd: string;
  /** The text of the file at `path`, or undefined when there is none. */
  readFile?: (path: string) => string | undefined;
  /** The Brewery's recipe and brewer files in `cwd` (`readBreweryFiles`). */
  readBrewery?: () => BreweryFiles;
  /** The local gate's personal denylist (`readDenylist`); doctor keeps only its path. */
  denylist?: () => DenylistState;
  /** The environment gh runs in, without the GitHub token variables; default this process's. */
  env?: NodeJS.ProcessEnv;
  /** The GitHub host to ask gh about; default the one `foedrum.jsonc` in `cwd` names. */
  githubHost?: string;
  /** Whether a path exists, for the keep-awake mechanism; default `existsSync`. */
  exists?: (path: string) => boolean;
  /** On Linux, whether AppArmor restricts unprivileged user namespaces; undefined when unknown. */
  restrictsUserns?: () => boolean | undefined;
  /** Each repository of the Brewery read at its base for the system map (`readDoctorMap`). */
  systemMap?: () => Promise<DoctorMapRepository[]>;
  /** The house-yeast rule files an attempt would leave out (`readDoctorHouseYeast`). */
  houseYeast?: () => Promise<DoctorHouseYeast>;
  /** The models the Brewery's brewer attempts reported, from its event log. */
  tasting?: () => TastingFact;
  /**
   * Whether each program is asked for its own login, which it is not for an agent that logs in
   * itself or when no agent is known; default what the files `cwd` holds say.
   */
  askLogin?: boolean;
  /**
   * The kinds of the agents in use, whose programs are asked; default what the files `cwd` holds
   * say, and claude alone where they say none.
   */
  agentKinds?: readonly string[];
}

// The list's state without its text: doctor never prints a word of it.
const denylistFact = (state: DenylistState): DenylistFact =>
  state.kind === 'set' ? { kind: 'set', path: state.path } : state;

/** Every tool's path and version answer, asked all at once. */
export const gatherDoctorFacts = async (shell: DoctorShell): Promise<DoctorFacts> => {
  const { exec, resolve, cwd } = shell;
  const ask = async (name: string, args: readonly string[]): Promise<ToolRun | undefined> => {
    const path = resolve(name);
    if (path === undefined) return undefined;
    const timeoutMs = VERSION_TIMEOUT_MS;
    const { exitCode, output, killed } = await exec(path, args, { cwd, timeoutMs });
    // Why the runner killed it comes first, so the report can say so.
    const why = whyKilled(killed, timeoutMs);
    return { path, exitCode, output: why === undefined ? output : `${why}\n${output}` };
  };
  // Brewers run only in a Job Object on Windows: node, doing nothing, held in one.
  const holdInJob = async (): Promise<DoctorFacts['jobObject']> => {
    const timeoutMs = VERSION_TIMEOUT_MS;
    const { exitCode, output, killed } = await exec(shell.execPath, ['-e', ''], {
      cwd,
      timeoutMs,
      jobObject: true,
    });
    const why = whyKilled(killed, timeoutMs);
    return { exitCode, output: why === undefined ? output : `${why}\n${output}` };
  };
  // A foedrum.jsonc that cannot be read (a folder, no permission) is a problem doctor reports.
  let config: string | undefined;
  let configUnreadable: string | undefined;
  try {
    config = shell.readFile?.(join(cwd, 'foedrum.jsonc'));
  } catch (error) {
    configUnreadable = messageOf(error);
  }
  // Whether pasta can forward a setup's resolver: unread, it cannot be relied on.
  let resolvConf: string | undefined;
  try {
    if (shell.platform === 'linux') resolvConf = shell.readFile?.('/etc/resolv.conf');
  } catch {
    // Left undefined: pastaResolverGap says the file cannot be read.
  }
  // Behind systemd-resolved's stub, its own file names the upstream server pasta forwards to.
  let systemdResolvConf: string | undefined;
  try {
    if (shell.platform === 'linux') {
      systemdResolvConf = shell.readFile?.('/run/systemd/resolve/resolv.conf');
    }
  } catch {
    // Left undefined: pastaUpstream names none.
  }
  // The Brewery's models.jsonc, for its tasted list: unread, doctor says why.
  let models: string | undefined;
  let modelsUnreadable: string | undefined;
  try {
    models = shell.readFile?.(join(cwd, 'models.jsonc'));
  } catch (error) {
    modelsUnreadable = messageOf(error);
  }
  // Whether this machine names a notify command: never a problem, and the command is not shown.
  let notify: DoctorFacts['notify'];
  try {
    if (shell.readFile !== undefined) {
      const text = shell.readFile(join(cwd, '.foedrum', 'local.jsonc'));
      const read = readJsonc(text ?? '{}', LocalConfig);
      notify = !read.valid ? 'unreadable' : read.value.notify === undefined ? 'not set' : 'set';
    }
  } catch {
    notify = 'unreadable';
  }
  const brewery = shell.readBrewery?.();
  const host = shell.githubHost ?? githubHostOfConfig(config);
  // A command doctor runs besides a version command: its exit code and what it printed, why the
  // runner killed it first. `undefined` when its program is not on PATH.
  const run = async (
    name: 'gh' | 'git',
    args: readonly string[],
    env?: NodeJS.ProcessEnv,
  ): Promise<CommandRun | undefined> => {
    const path = resolve(name);
    if (path === undefined) return undefined;
    const timeoutMs = VERSION_TIMEOUT_MS;
    const ran = await exec(path, args, { cwd, timeoutMs, ...(env === undefined ? {} : { env }) });
    const why = whyKilled(ran.killed, timeoutMs);
    // gh auth status prints to stderr when there is no login; git config prints to stdout.
    const output = name === 'git' ? ran.stdout : ran.output;
    return { exitCode: ran.exitCode, output: why === undefined ? output : `${why}\n${output}` };
  };
  // As Foedrum's own calls are made: without a token variable, which gh would take instead.
  const asking = Promise.all([
    run(
      'gh',
      ['auth', 'status', '--hostname', host],
      withoutGitHubTokens(shell.env ?? process.env, shell.platform),
    ),
    run('git', ['config', '--null', '--get-regexp', '^credential\\.']),
  ]);
  const inUse = shell.agentKinds ?? agentKindsInUse(config, models, brewery, modelsUnreadable);
  const kinds = inUse.length === 0 ? [claudeAgent.name] : inUse;
  // The programs of agents in use that are none of doctor's own tools.
  const askingOthers = Promise.all(
    kinds
      .filter((kind) => !Object.hasOwn(VERSION_ARGS, kind))
      .map(async (kind) => [kind, await ask(kind, ['--version'])] as const),
  );
  const askTool = (name: ToolName) => ask(name, VERSION_ARGS[name]);
  const [jobObject, npm, git, gh, claude, bwrap, socat, pasta, slirp4netns, agentBrowser] =
    await Promise.all([
      shell.platform === 'win32' ? holdInJob() : undefined,
      ...(
        [
          'npm',
          'git',
          'gh',
          'claude',
          'bwrap',
          'socat',
          'pasta',
          'slirp4netns',
          'agent-browser',
        ] as const
      ).map(askTool),
    ]);
  const [login, credentials] = await asking;
  const tools = {
    npm,
    git,
    gh,
    claude,
    bwrap,
    socat,
    pasta,
    slirp4netns,
    'agent-browser': agentBrowser,
    ...Object.fromEntries(await askingOthers),
  };
  // Only the exit code is kept: what a program prints names the person's account. The brewers' own
  // environment, so a key exported here is no login of the agent.
  const loginOf = async (kind: string): Promise<CommandRun | undefined> => {
    const path = (tools as Readonly<Record<string, ToolRun | undefined>>)[kind]?.path;
    const args = programOf(kind)?.loginCheckArgs;
    if (path === undefined || args === undefined) return undefined;
    const env = brewerBaseEnv(shell.env ?? process.env, shell.platform);
    const { exitCode } = await exec(path, args, { cwd, timeoutMs: VERSION_TIMEOUT_MS, env });
    return { exitCode, output: '' };
  };
  const asks = shell.askLogin ?? agentAsksLogin(config, models, brewery, modelsUnreadable);
  const logins = await Promise.all(
    (asks ? kinds : []).map(async (kind) => [kind, await loginOf(kind)] as const),
  );
  const agentLogin = logins[0]?.[1];
  // Behind the stub pasta is given the upstream server only if its own help names the option.
  const pastaDnsHost =
    pasta !== undefined && pastaUpstream(resolvConf, systemdResolvConf) !== undefined
      ? namesDnsHost(await exec(pasta.path, ['--help'], { cwd, timeoutMs: VERSION_TIMEOUT_MS }))
      : undefined;
  const systemMap = await shell.systemMap?.();
  const houseYeast = await shell.houseYeast?.();
  const restrictsUserns = shell.restrictsUserns?.();
  // What brewerBaseEnv leaves out. Names only, so no value can reach the report.
  const key = envNameKey(shell.platform);
  const ignoredVariables = Object.entries(shell.env ?? process.env)
    .flatMap(([name, value]) =>
      value && CLAUDE_LOGIN.prefixes.some((prefix) => key(name).startsWith(prefix)) ? [name] : [],
    )
    .sort();
  const tasting = shell.tasting?.();
  return {
    platform: shell.platform,
    kernelRelease: shell.kernelRelease,
    node: shell.node,
    tools,
    github: { host, login, credentials },
    ...(agentLogin === undefined ? {} : { login: agentLogin }),
    ...(logins.length > 1 ? { logins: Object.fromEntries(logins) } : {}),
    // Found on PATH, never run: starting it would hold the machine awake.
    keepAwake: awakeMechanism({
      platform: shell.platform,
      resolve,
      env: shell.env ?? process.env,
      exists: shell.exists ?? existsSync,
    }),
    ...(notify === undefined ? {} : { notify }),
    ...(jobObject === undefined ? {} : { jobObject }),
    ...(restrictsUserns === undefined ? {} : { restrictsUserns }),
    ...(resolvConf === undefined ? {} : { resolvConf }),
    ...(systemdResolvConf === undefined ? {} : { systemdResolvConf }),
    ...(pastaDnsHost === undefined ? {} : { pastaDnsHost }),
    ...(config === undefined ? {} : { config }),
    ...(configUnreadable === undefined ? {} : { configUnreadable }),
    ...(brewery === undefined ? {} : { brewery }),
    ...(shell.denylist === undefined ? {} : { denylist: denylistFact(shell.denylist()) }),
    ...(systemMap === undefined ? {} : { systemMap }),
    ...(houseYeast === undefined ? {} : { houseYeast }),
    ...(ignoredVariables.length === 0 ? {} : { ignoredVariables }),
    ...(models === undefined ? {} : { models }),
    ...(modelsUnreadable === undefined ? {} : { modelsUnreadable }),
    ...(tasting === undefined ? {} : { tasting }),
    ...(tasting?.slowLoop === undefined ? {} : { slowLoop: tasting.slowLoop }),
  };
};
