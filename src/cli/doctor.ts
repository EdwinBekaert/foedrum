// `foedrum doctor`, the core: turns facts gathered from the machine into a report of the tools
// Foedrum needs, the effective isolation level and what is missing. doctor-facts.ts gathers the
// facts. The rules are docs/design/platform/isolation.md's.

import type { Remembered } from '../brewers/agent.ts';
import { loginNames } from '../brewers/claude/kind.ts';
import { assembleBrewerPrompt } from '../brewers/prompt.ts';
import { commandLine, testGateOf } from '../checks/gravity.ts';
import { readTestLine } from '../checks/test-line.ts';
import type { SlowLoop } from '../engine/event-store.ts';
import { AGENT_BROWSER_INSTALL } from '../engine/proof.ts';
import {
  type BreweryFile,
  type BreweryFiles,
  type Catalog,
  INVALID_RECIPES,
  loadRecipes,
  replacedDefaults,
} from '../engine/recipe-files.ts';
import { rolesOf } from '../engine/roles.ts';
import { missingSchedules } from '../engine/schedules.ts';
import { mapLines } from '../engine/system-map.ts';
import {
  isRecent,
  type ModelUsed,
  type StepInUse,
  TASTING_DAYS,
  type TastingSuggestions,
  tastingSuggestions,
} from '../engine/tasting-suggestions.ts';
import { pastaResolverGap, pastaUpstream, setupStack } from '../platform/check-sandbox.ts';
import { environmentVariable } from '../platform/executables.ts';
import type { AwakeMechanism } from '../platform/keep-awake.ts';
import { isBefore, printedVersion } from '../platform/tool-versions.ts';
import { agentEnv } from '../schemas/attempt-settings.ts';
import { BreweryConfig, type TurnedOff } from '../schemas/brewery-config.ts';
import { agentOf, type ModelLevel } from '../schemas/models.ts';
import { readJsonc } from '../schemas/read.ts';
import { agentInUse } from './agent-in-use.ts';
import { columns } from './columns.ts';
import { agentChecks } from './doctor-agent.ts';
import type { DoctorHouseYeast } from './doctor-house-yeast.ts';
import type { DoctorMapRepository } from './doctor-map.ts';
import { oneLine, printable } from './printable.ts';
import {
  breweryFileProblems,
  githubHostname,
  joinedLines,
  levelsInUse,
  mergedModels,
} from './serve-config.ts';
import { lastSlowLoopLine } from './serve-slow-loop.ts';

/** The tools doctor looks for on PATH. */
export type ToolName =
  'npm' | 'git' | 'gh' | 'claude' | 'bwrap' | 'socat' | 'pasta' | 'slirp4netns' | 'agent-browser';

/** A tool found on PATH, and what its version command answered. */
export interface ToolRun {
  path: string;
  /** The exit code of the version command; `null` when it could not start or was killed. */
  exitCode: number | null;
  output: string;
}

export interface DoctorFacts {
  platform: NodeJS.Platform;
  /** `os.release()`; on Linux it tells WSL 1 and WSL 2 apart. */
  kernelRelease: string;
  /** `process.versions.node` */
  node: string;
  /** Each tool, or `undefined` when it is not on PATH. */
  tools: Readonly<Record<ToolName, ToolRun | undefined>>;
  /**
   * On Windows, how a process held in a Job Object answered: brewers run only in one.
   * `undefined` elsewhere.
   */
  jobObject?: { exitCode: number | null; output: string } | undefined;
  /**
   * On Linux, the host's /etc/resolv.conf, for whether pasta can forward a setup's resolver;
   * absent when it cannot be read.
   */
  resolvConf?: string | undefined;
  /**
   * On Linux, systemd-resolved's /run/systemd/resolve/resolv.conf, which lists its upstream
   * servers; absent when it cannot be read.
   */
  systemdResolvConf?: string | undefined;
  /**
   * On Linux, whether pasta's own `--help` names `--dns-host`, which forwards a setup's resolver to
   * systemd-resolved's upstream server; absent when pasta was not asked.
   */
  pastaDnsHost?: boolean | undefined;
  /** The text of foedrum.jsonc in the working directory; absent when there is none. */
  config?: string | undefined;
  /** Why foedrum.jsonc could not be read, when it is there and could not be. */
  configUnreadable?: string | undefined;
  /** The Brewery's recipe and brewer files in the working directory. */
  brewery?: BreweryFiles | undefined;
  /** gh's login and git's credential helpers for the Brewery's GitHub host. */
  github?: GitHubFacts | undefined;
  /**
   * What the agent's own login check answered, by its exit code alone: what it prints names the
   * account. Absent when the agent logs in itself or the program is not on PATH.
   */
  login?: CommandRun | undefined;
  /** Whether the local gate's personal denylist is set, and where; never its words. */
  denylist?: DenylistFact | undefined;
  /** On Linux, whether AppArmor restricts unprivileged user namespaces, which bwrap needs. */
  restrictsUserns?: boolean | undefined;
  /** How this machine is kept awake while an attempt runs, or why it cannot be. */
  keepAwake?: AwakeMechanism | undefined;
  /** Each repository of the Brewery read at its base for the system map. */
  systemMap?: readonly DoctorMapRepository[] | undefined;
  /** The house-yeast rule files an attempt would leave out, and the repositories not read. */
  houseYeast?: DoctorHouseYeast | undefined;
  /**
   * The names, never a value, of the `ANTHROPIC_*` variables doctor's environment sets, which no
   * brewer is given; absent when it sets none.
   */
  ignoredVariables?: readonly string[] | undefined;
  /** The text of the Brewery's models.jsonc, for its tasted list; absent when there is none. */
  models?: string | undefined;
  /** Why models.jsonc could not be read, when it is there and could not be. */
  modelsUnreadable?: string | undefined;
  /** The brewer attempts of the event log that reported a model, and when doctor read them. */
  tasting?: TastingFact | undefined;
  /** The last serve loop that took longer than 60 s, from the Brewery's store; absent when none did. */
  slowLoop?: SlowLoop | undefined;
  /** Whether .foedrum/local.jsonc names a notify command, when doctor read it. */
  notify?: 'set' | 'not set' | 'unreadable' | undefined;
}

/** The models brewer attempts reported, as the event log holds them, read `at`. */
export interface TastingFact {
  used: readonly ModelUsed[];
  at: Date;
  /** Why the event log could not be read, when it is there and could not be. */
  unreadable?: string;
  /**
   * The schema version of an event log older than this Foedrum reads, which the next brew or
   * serve upgrades by itself.
   */
  olderSchema?: number;
  /** The last serve loop that took longer than 60 s, read from the same log. */
  slowLoop?: SlowLoop;
  /** What each named agent's attempts recorded that still holds, by agent name. */
  remembered?: ReadonlyMap<string, readonly Remembered[]>;
}

/** The denylist's state as doctor reports it: its path, never its words or their count. */
export type DenylistFact =
  { kind: 'none' | 'set'; path: string } | { kind: 'unreadable'; path: string; why: string };

/** How a command answered: its exit code (`null` when it could not start or was killed) and output. */
export interface CommandRun {
  exitCode: number | null;
  output: string;
}

/** What doctor asks about the GitHub host Foedrum reaches through gh's own login. */
export interface GitHubFacts {
  /** gh's `--hostname`: `github.com`, a GitHub Enterprise host or `github.localhost`. */
  host: string;
  /** `gh auth status --hostname <host>`, without the token variables; undefined without gh. */
  login: CommandRun | undefined;
  /** What `git config --null --get-regexp ^credential\.` printed; undefined without git. */
  credentials: CommandRun | undefined;
}

/** The isolation levels Foedrum can reach without configuration. */
export type IsolationLevel = 'sandboxed' | 'permissions only';

/** One row of the report: a tool, its version and where it is; no path when it was not found. */
export interface ToolLine {
  name: string;
  /** `undefined` when the tool did not report one. */
  version: string | undefined;
  path: string | undefined;
}

export interface Problem {
  /** A required problem stops Foedrum from running brewers; doctor then exits 1. */
  required: boolean;
  what: string;
  fix: string;
}

/** The prompt a brewer's own files build: its instructions and its lens inputs. */
export interface PromptSize {
  brewer: string;
  /** Its file: `brewers/<name>.md` or `defaults/brewers/<name>.md`. */
  path: string;
  /** In UTF-8. */
  bytes: number;
  /** An estimate: the bytes divided by 4, rounded up. */
  tokens: number;
}

export interface Diagnosis {
  tools: readonly ToolLine[];
  /** On Linux with a stack, which one a setup's network comes from and whether it is isolated. */
  setupNetwork?: string;
  /** The environment's variables no brewer is given, when it sets any; never a problem. */
  ignoredVariables?: string;
  /**
   * Where brewers' model traffic goes, when the settings of the agent in use set
   * ANTHROPIC_BASE_URL; never a problem.
   */
  modelTraffic?: string;
  /** The agent every brewer step runs on, when foedrum.jsonc reads; never a problem. */
  agent?: string;
  /**
   * What the agent in use says of its levels, of what its attempts remember and of what it cannot
   * do, when doctor read it whole; never a problem.
   */
  agentLines?: readonly string[];
  /** What serve's start says of the agent in use besides its refusals. */
  startNotes?: readonly string[];
  /** How this machine is kept awake while an attempt runs; never a problem. */
  keepAwake?: AwakeMechanism;
  /** What could be tasted next, in one line, when doctor read the event log. */
  tasting?: string;
  /** Whether this machine names a notify command; never a problem. */
  notify?: DoctorFacts['notify'];
  /** The last serve loop that took long, in one line, when the store holds one; never a problem. */
  serve?: string;
  isolation: { level: IsolationLevel; why: string };
  advice: readonly string[];
  problems: readonly Problem[];
  /**
   * The paths of Foedrum's default files the Brewery's recipes use, when doctor read its files
   * and they load: those it has no file of the same name for.
   */
  defaults?: readonly string[];
  /** What foedrum.jsonc turns off, when doctor read it and it says so. */
  turnedOff?: TurnedOff;
  /** Each brewer in use's prompt from its own files, when doctor read them and they load. */
  prompts?: readonly PromptSize[];
  /** What doctor noticed about the Brewery's files, when it read them; never a problem. */
  notices?: readonly string[];
  /** The local gate's denylist, when doctor looked for it. */
  denylist?: DenylistFact;
  /** The system map's lines, whole, when the Brewery has repositories. */
  systemMap?: readonly string[];
  /** Each repository's test in the check step and its full gate, when foedrum.jsonc reads. */
  testGates?: readonly string[];
  /** How many check steps run at once, when foedrum.jsonc reads. */
  checkConcurrency?: string;
  /** No required problem. */
  ok: boolean;
}

// package.json's engines.
const MIN_NODE = [24, 15] as const;
// `git merge-tree --write-tree`, which the base check of open pull requests runs, came in 2.38.0;
// GIT_CONFIG_COUNT, which a brewer's forced configuration rests on, in 2.31.0.
const MIN_GIT = [2, 38, 0] as const;
const GIT_INSTALL = 'install git 2.38.0 or later, https://git-scm.com/downloads';
// gh keeps its login in the OS keyring by default from 2.26.0, and from 2.97.0 prints an answer
// with terminal escape sequences, a job's log, only when asked to.
const MIN_GH = [2, 97, 0] as const;
const GH_INSTALL =
  'install the GitHub CLI 2.97.0 or later, https://cli.github.com, then run gh auth login';
// The helper `gh auth setup-git` writes: `!gh auth git-credential`, with gh's path.
// gh's token line, masked or not, and anything that looks like a token, never quoted in a report.
const TOKEN_LINE = /token:|\b(?:gh[opsu]_|github_pat_)/i;
const GH_HELPER = /(?:^|[\s!'"\\/])gh(?:\.exe)?['"]?\s+auth\s+git-credential(?:\s|$)/i;

const SANDBOX_TOOLS = 'bubblewrap and socat';
const WSL2_ADVICE =
  'For untrusted repositories, run Foedrum inside WSL2, where shell commands are sandboxed.';
/**
 * What each level keeps from gh's login. What Claude Code's sandbox hides is its docs' to say, so
 * the advice points to them and names no place. Check steps run in an OS sandbox of Foedrum's own
 * with no network, outside one only on native Windows.
 */
const SANDBOX_DOCS =
  "Claude Code's sandbox limits what a brewer's commands read: see its sandboxing docs, https://code.claude.com/docs/en/sandboxing.";
const WRITTEN_DOWN =
  'A login a brewer did read is stopped at the push and left out of the pull request and the status comment when it looks like one.';
/** Where check steps run: bwrap or sandbox-exec, and outside one on native Windows. */
const CHECKS_SANDBOXED =
  "Check steps run in an OS sandbox of their own, with no network and the home folder hidden, so they can't read gh's login.";
const CHECKS_IN_BUBBLEWRAP =
  "Check steps run only in bubblewrap's sandbox, with no network and the home folder hidden; where it cannot start, they do not run.";
const CHECKS_ON_WINDOWS =
  "On native Windows, check steps run outside any sandbox, so they can still read gh's login.";
const permissionsOnlyAdvice = (sandbox: string | undefined, windows = false) =>
  [
    `${windows ? 'A brewer or a check step runs' : 'A brewer runs'} as you here, so it can still read gh's login from the OS keyring or its hosts file.`,
    ...(sandbox === undefined ? [] : [`${sandbox}, ${SANDBOX_DOCS}`]),
    WRITTEN_DOWN,
    windows ? CHECKS_ON_WINDOWS : CHECKS_IN_BUBBLEWRAP,
  ].join(' ');
const SANDBOXED_ADVICE = `${SANDBOX_DOCS} ${WRITTEN_DOWN} ${CHECKS_SANDBOXED}`;
const wsl2Sandbox = (windows: boolean) =>
  permissionsOnlyAdvice('In WSL2, on the sandboxed level', windows);

/**
 * Ubuntu 24.04 and later keep bwrap from making the user namespaces its sandbox needs, unless an
 * AppArmor profile lets it: Claude Code's sandbox docs, "Ubuntu 24.04 and later: allow bubblewrap to
 * create user namespaces".
 */
const USERNS_ADVICE =
  'AppArmor restricts unprivileged user namespaces here (kernel.apparmor_restrict_unprivileged_userns is 1), so bwrap cannot make its sandbox unless a profile lets it: brewers\' sandboxed commands and check steps then do not start. Add the AppArmor profile for /usr/bin/bwrap that Claude Code\'s sandbox docs give (https://code.claude.com/docs/en/sandboxing, "Ubuntu 24.04 and later: allow bubblewrap to create user namespaces"), then run sudo systemctl reload apparmor.';

/**
 * The system map as doctor read it: each repository's line with the commit its base was
 * read at, or why it was not, and its map lines whole, as the planners' input has them before its cut.
 */
export const systemMapLines = (repositories: readonly DoctorMapRepository[]): string[] => {
  const mapped = repositories.map(({ repo, description, read }) => ({
    repo,
    ...(description === undefined ? {} : { description }),
    ...('entry' in read ? { entry: read.entry } : {}),
  }));
  return repositories.flatMap(({ repo, base, read, undocumented }, at) => [
    'commit' in read
      ? `- ${repo}, base ${base} at ${read.commit.slice(0, 12)}`
      : `- ${repo}, base ${base}: not read, ${oneLine(printable(read.unread))}`,
    ...mapLines(mapped[at] ?? { repo }, mapped).map((line) => `  ${line}`),
    ...(undocumented === undefined
      ? []
      : [
          `  ${undocumented} names no docs part, so the documentation step is skipped: add "docs": {"pages": [{"paths": ["README.md"], "describes": ["src/**"]}]} with your own globs, or "docs": "none"`,
        ]),
  ]);
};

/** What a tool, or the runner that could not start it, said first. */
const firstLine = (run: { output: string }): string | undefined =>
  run.output
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line !== '');

const toolLine = (name: ToolName, run: ToolRun | undefined): ToolLine => ({
  name,
  version: printedVersion(run),
  path: run?.path,
});

/** The stack a Linux setup's namespace gets the network from, as a setup chooses it. */
const stackOf = (facts: DoctorFacts) =>
  setupStack(
    { pasta: facts.tools.pasta !== undefined, slirp4netns: facts.tools.slirp4netns !== undefined },
    facts.resolvConf,
    usableSystemdConf(facts),
  );

/** systemd-resolved's file, which counts only where pasta's own help names `--dns-host`. */
const usableSystemdConf = (facts: DoctorFacts): string | undefined =>
  facts.pastaDnsHost === true ? facts.systemdResolvConf : undefined;

/** The fix that keeps a setup isolated where systemd-resolved runs. */
const LINK_ADVICE =
  'where systemd-resolved runs, link its file with sudo ln -sf /run/systemd/resolve/resolv.conf /etc/resolv.conf, which keeps the setup isolated';

/**
 * The user-mode network stack a Linux setup's namespace gets the network from, or slirp4netns as
 * missing. pasta prints its version as its first line's second word
 * (`pasta 2024_09_06.6b38f07`), not a dotted number; Ubuntu 24.04's says `pasta unknown version`.
 */
const stackLine = (facts: DoctorFacts): ToolLine => {
  const { pasta, slirp4netns } = facts.tools;
  if (stackOf(facts) !== 'pasta' || pasta === undefined)
    return toolLine('slirp4netns', slirp4netns);
  const said = pasta.exitCode === 0 ? firstLine(pasta)?.split(/\s+/)[1] : undefined;
  return { name: 'pasta', version: said === 'unknown' ? undefined : said, path: pasta.path };
};

/** Which stack a Linux setup's network comes from, and whether it is isolated. */
const setupNetworkLine = (facts: DoctorFacts): string | undefined => {
  if (facts.platform !== 'linux') return undefined;
  const systemdConf = usableSystemdConf(facts);
  const gap = pastaResolverGap(facts.resolvConf, systemdConf);
  const upstream = pastaUpstream(facts.resolvConf, systemdConf);
  const stack = stackOf(facts);
  switch (stack) {
    case undefined:
      return undefined;
    case 'pasta':
      if (gap !== undefined) {
        return `Setup network: pasta, isolated, but ${gap}: a setup cannot look names up; ${LINK_ADVICE}, or else install slirp4netns, which is not isolated`;
      }
      return upstream === undefined
        ? 'Setup network: pasta, isolated (a mount namespace of its own on an empty root)'
        : `Setup network: pasta, isolated (a mount namespace of its own on an empty root; names looked up through systemd-resolved's upstream ${upstream})`;
    case 'slirp4netns': {
      const passedOver =
        facts.tools.pasta === undefined ? '' : `; pasta is here, but ${gap}: ${LINK_ADVICE}`;
      return `Setup network: slirp4netns, not isolated: a taken-over slirp4netns reaches the home folder and /run/user${passedOver}`;
    }
    default: {
      const never: never = stack;
      throw new Error(`no network stack ${String(never)}`);
    }
  }
};

/**
 * Where the model traffic of the brewers on `agent` goes, by the ANTHROPIC_BASE_URL its settings
 * set. Only the origin is shown, since a user, password, path, query or fragment may hold a key;
 * an address that is not http or https is not quoted at all.
 */
const modelTrafficLine = (agent: string, address: string | undefined): string | undefined => {
  if (address === undefined) return undefined;
  const url = URL.parse(address);
  const setting = `ANTHROPIC_BASE_URL in the settings of the agent ${agent}`;
  return url === null || (url.protocol !== 'http:' && url.protocol !== 'https:')
    ? `Model traffic: ${setting} is not an http or https address doctor can read; its brewers are given it`
    : `Model traffic: ${url.origin} (${setting}); its brewers send their prompts and the code they read there`;
};

/** Variables' names on one line; never a value. */
const namesOf = (names: readonly string[]): string =>
  names.map((name) => oneLine(printable(name))).join(', ');

/** The environment's variables no brewer is given, and where what they hold belongs. */
const ignoredVariablesLine = (names: readonly string[] | undefined): string | undefined => {
  if (names === undefined) return undefined;
  const model = names.some((name) => name.toUpperCase() === 'ANTHROPIC_MODEL')
    ? ', and ANTHROPIC_MODEL\'s model in its "models"'
    : '';
  return `Ignored: no brewer gets ${namesOf(names)} from this environment; a login goes in an "apiKeyHelper" in the agent's "settings" in models.jsonc, so no key is committed, and anything else a brewer needs of them in the "env" there${model}`;
};

/** A login in the `env` of the agent in use: only a sandbox hides it from brewers' commands. */
const envLoginProblems = (
  agent: string,
  settings: Readonly<Record<string, unknown>> | undefined,
): Problem[] => {
  const names = loginNames(settings);
  return names.length === 0
    ? []
    : [
        {
          required: false,
          what: `the "env" of the agent ${agent} in models.jsonc sets ${namesOf(names)}, which may hold a key that its brewers' commands can read where no sandbox hides it`,
          fix: `give a login through an "apiKeyHelper" in the agent's "settings" instead, so no key is committed`,
        },
      ];
};

/** A setup does not start on Linux without a stack; a Brewery without one needs neither. */
const stackProblems = ({ platform, tools }: DoctorFacts): Problem[] =>
  platform === 'linux' && tools.pasta === undefined && tools.slirp4netns === undefined
    ? [
        {
          required: false,
          what: 'slirp4netns or pasta (passt) not found',
          fix: "a repository's setup does not start without it; install slirp4netns (Debian and Ubuntu: sudo apt install slirp4netns; Fedora and Arch usually have slirp4netns or passt with Podman)",
        },
      ]
    : [];

const isTooOld = (node: string): boolean => isBefore(node, MIN_NODE);

/**
 * The host gh reaches the Brewery's GitHub on: the one foedrum.jsonc's `githubApi` names, else
 * `github.com`, also when the file is missing or not valid.
 */
export const githubHostOfConfig = (config: string | undefined): string => {
  const read = config === undefined ? undefined : readJsonc(config, BreweryConfig);
  return read?.valid === true ? githubHostname(read.value) : 'github.com';
};

// Whether a credential URL from git's configuration covers every https URL of `host`: the same
// scheme and host, no user, port or path that would narrow it.
const coversHost = (pattern: string, host: string): boolean => {
  const url = URL.parse(pattern);
  if (url === null || url.protocol !== 'https:' || url.username !== '' || url.port !== '') {
    return false;
  }
  return url.hostname === host.toLowerCase() && (url.pathname === '' || url.pathname === '/');
};

/**
 * The credential helpers git asks for `https://<host>`, in order, from what
 * `git config --null --get-regexp ^credential\.` printed: `credential.helper` and
 * `credential.<url>.helper` of a URL that covers the host, where an empty value clears the list
 * before it, as git does.
 */
export const credentialHelpersFor = (host: string, listed: string): string[] => {
  const helpers: string[] = [];
  for (const entry of listed.split('\0')) {
    const newline = entry.indexOf('\n');
    const key = newline === -1 ? entry : entry.slice(0, newline);
    const value = newline === -1 ? '' : entry.slice(newline + 1);
    const helper = /^credential\.(?:(.+)\.)?helper$/i.exec(key);
    if (helper === null) continue;
    if (helper[1] !== undefined && !coversHost(helper[1], host)) continue;
    if (value === '') helpers.length = 0;
    else helpers.push(value);
  }
  return helpers;
};

// gh, its login and git's credential helper: Foedrum reaches GitHub only through gh's
// own login, for the API and, as git's credential helper, for pushes.
const githubProblems = ({ tools, github }: DoctorFacts): Problem[] => {
  const host = github?.host ?? 'github.com';
  const version = printedVersion(tools.gh);
  if (version === undefined) return requiredProblems('gh', tools.gh, GH_INSTALL);
  if (isBefore(version, MIN_GH)) {
    return [{ required: true, what: `gh ${version} is too old`, fix: GH_INSTALL }];
  }
  const problems: Problem[] = [];
  const login = github?.login;
  // What gh said after the host's own line, unless it only says what the problem says already.
  const said = login?.output
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line !== '' && line !== host && !TOKEN_LINE.test(line));
  const because = said === undefined || /not logged in/i.test(said) ? '' : ` (${said})`;
  if (login !== undefined && login.exitCode === null) {
    problems.push({
      required: true,
      what: `gh auth status --hostname ${host} did not answer${because}`,
      fix: `check that gh auth status --hostname ${host} works`,
    });
  } else if (login !== undefined && login.exitCode !== 0) {
    problems.push({
      required: true,
      what: `gh is not logged in to ${host}${because}`,
      fix: `run gh auth login --hostname ${host}`,
    });
  }
  const credentials = github?.credentials;
  // git exits 1 when nothing matches: no helper at all. Any other failure says nothing of them.
  if (credentials !== undefined && credentials.exitCode !== 0 && credentials.exitCode !== 1) {
    const first = firstLine(credentials);
    problems.push({
      required: false,
      what: `git config did not list its credential helpers${first === undefined ? '' : ` (${first})`}`,
      fix: 'check that git config --get-regexp ^credential\\. works in this folder',
    });
  } else if (credentials !== undefined) {
    const { exitCode, output } = credentials;
    const [first] = credentialHelpersFor(host, exitCode === 0 ? output : '');
    if (first === undefined || !GH_HELPER.test(first)) {
      problems.push({
        required: false,
        what:
          first === undefined
            ? `git has no credential helper for https://${host}`
            : `git asks ${first} for https://${host} credentials, not gh`,
        fix: `run gh auth setup-git --hostname ${host}, so git pushes with gh's login`,
      });
    }
  }
  return problems;
};

// git, and one that reads the configuration a brewer's git is given in its environment.
const gitProblems = (run: ToolRun | undefined): Problem[] => {
  const version = printedVersion(run);
  if (version === undefined) {
    return requiredProblems('git', run, 'install git, https://git-scm.com/downloads');
  }
  return isBefore(version, MIN_GIT)
    ? [{ required: true, what: `git ${version} is too old`, fix: GIT_INSTALL }]
    : [];
};

// git, gh and claude: Foedrum cannot run brewers without them.
const requiredProblems = (name: 'git' | 'gh' | 'claude', run: ToolRun | undefined, fix: string) => {
  if (run === undefined) return [{ required: true, what: `${name} not found`, fix }];
  if (printedVersion(run) === undefined) {
    const said = firstLine(run);
    return [
      {
        required: true,
        what: `${name} at ${run.path} did not report a version`,
        fix:
          said === undefined
            ? `check that \`${name} --version\` works`
            : `\`${name} --version\` failed: ${said}`,
      },
    ];
  }
  return [];
};

// Windows: a brewer's processes run in a kill-on-close Job Object, so a stop ends them all; the
// helper that makes one needs PowerShell in Full Language mode.
const jobObjectProblems = ({ platform, jobObject }: DoctorFacts): Problem[] => {
  if (platform !== 'win32' || jobObject === undefined || jobObject.exitCode === 0) return [];
  const said = firstLine(jobObject);
  return [
    {
      required: true,
      what: `Windows cannot hold a brewer's processes in a Job Object${said === undefined ? '' : ` (${said})`}`,
      fix: 'Foedrum needs PowerShell in Full Language mode to stop every process a brewer starts; where a policy keeps it in Constrained Language Mode, run Foedrum inside WSL2',
    },
  ];
};

// foedrum.jsonc, when the working directory has one: a config that does not pass its schema (two
// repositories with one alias, say) stops the Brewery, so doctor says why, in one line.
const configProblems = ({ config, configUnreadable }: DoctorFacts): Problem[] => {
  if (configUnreadable !== undefined) {
    return [{ required: true, what: 'foedrum.jsonc cannot be read', fix: configUnreadable }];
  }
  if (config === undefined) return [];
  const read = readJsonc(config, BreweryConfig);
  if (read.valid) return [];
  return [{ required: true, what: 'foedrum.jsonc is not valid', fix: joinedLines(read.reason) }];
};

/** Above this many tokens (estimated), a brewer's prompt gets a notice. */
export const COSTLY_PROMPT_TOKENS = 8_000;
/** The estimate's bytes per token, with no tokenizer: only the order of magnitude matters. */
const BYTES_PER_TOKEN = 4;

/** Each brewer's prompt from its instructions and lens inputs, in its inputs' order. */
const promptSizes = ({ brewers }: Catalog): PromptSize[] =>
  brewers.map(({ name, path, brewer, instructions, lenses }) => {
    const inputs = brewer.inputs.flatMap(({ name: input, from }) => {
      const lens = from.startsWith('lens:') ? lenses?.get(from.slice('lens:'.length)) : undefined;
      if (lens === undefined) return [];
      const source = { kind: 'lens' as const, lens: lens.name, path: lens.path };
      return [{ name: input, source, text: lens.text }];
    });
    // The nonce's length is fixed, so its value does not change the size.
    const assembled = assembleBrewerPrompt(instructions, inputs);
    // A lens holding this prompt's random nonce: about 2^-128 by chance.
    if (assembled.kind === 'refused') throw new Error(`a lens of ${path} holds the prompt's nonce`);
    const bytes = Buffer.byteLength(assembled.prompt, 'utf8');
    return { brewer: name, path, bytes, tokens: Math.ceil(bytes / BYTES_PER_TOKEN) };
  });

/** A text compared without its outer and repeated white space or its letter case. */
const normal = (text: string): string => text.trim().replace(/\s+/g, ' ').toLowerCase();

const BOM = String.fromCodePoint(0xfeff);

/**
 * An ATX heading's text, without its closing `#`s; `undefined` when `line` is no heading. String
 * operations past the opening, so a long run of spaces is read once, never backtracked over.
 */
const headingOf = (line: string): string | undefined => {
  const open = /^ {0,3}#{1,6}(?:[ \t]|$)/.exec(line);
  if (open === null) return undefined;
  const text = line.slice(open[0].length).trim();
  let end = text.length;
  while (end > 0 && text[end - 1] === '#') end -= 1;
  // The closing `#`s count only after white space, or as the whole text.
  if (end === 0) return '';
  return end === text.length || !/[ \t]/.test(text[end - 1] ?? '')
    ? text
    : text.slice(0, end).trim();
};

/**
 * The headings and marked lines of a Markdown text, outside fenced code: an ATX
 * heading by its text, and a line or list item that starts with a bold phrase by that phrase. A
 * fence closes only with its own character, at least as long, and a backtick fence's opening
 * line holds no other backtick, as in CommonMark.
 */
const marksOf = (text: string): { what: string; text: string }[] => {
  const marks: { what: string; text: string }[] = [];
  let fence: { char: string; length: number } | undefined;
  const lines = (text.startsWith(BOM) ? text.slice(BOM.length) : text).split(/\r?\n/);
  for (const line of lines) {
    if (fence !== undefined) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
      if (close?.[0] === fence.char && close.length >= fence.length) fence = undefined;
      continue;
    }
    const open = /^ {0,3}(?:(`{3,})[^`]*|(~{3,}).*)$/.exec(line);
    const run = open?.[1] ?? open?.[2];
    if (run !== undefined) {
      fence = { char: run[0] ?? '', length: run.length };
      continue;
    }
    const heading = headingOf(line);
    if (heading !== undefined && heading !== '') {
      marks.push({ what: 'heading', text: heading });
      continue;
    }
    const marked = /^ {0,3}(?:(?:[-*+]|\d+[.)])\s+)?\*\*(.+?)\*\*/.exec(line)?.[1];
    if (marked !== undefined) marks.push({ what: 'marked line', text: marked });
  }
  return marks;
};

/** What a Brewery file that replaces a default drops from it. */
const replacementNotice = (own: BreweryFile, replaced: BreweryFile): string => {
  const replaces = `${own.path} replaces ${replaced.path}`;
  // A copy doctor could not read is compared with nothing: its problem line says why.
  if (!('text' in own)) return replaces;
  const marks = 'text' in replaced ? marksOf(replaced.text) : [];
  // A heading is kept only by a heading, and a marked line only by a marked line.
  const key = (mark: { what: string; text: string }) => `${mark.what}: ${normal(mark.text)}`;
  const kept = new Set(marksOf(own.text).map(key));
  const dropped = [
    ...new Set(
      marks
        .filter((mark) => !kept.has(key(mark)))
        .map(({ what, text }) => `${what} "${text.trim()}"`),
    ),
  ];
  if (marks.length === 0) return replaces;
  return dropped.length === 0
    ? `${replaces} and keeps every heading and marked line of it`
    : `${replaces} and drops: ${dropped.join(', ')}`;
};

/** The line of what the Brewery turned off, by kind, or none when it turned nothing off. */
const turnedOffLines = (turnedOff: TurnedOff): string[] => {
  const kinds = Object.entries(turnedOff)
    .filter(([, names]) => names?.length)
    .map(([kind, names]) => `${kind} ${names?.join(', ')}`);
  return kinds.length === 0 ? [] : [`Turned off: ${kinds.join('; ')}`];
};

/** Costly prompts, then the Brewery's brewers and lenses nothing names. */
const catalogNotices = (
  catalog: Catalog,
  defaults: readonly string[],
  prompts: readonly PromptSize[],
): string[] => [
  ...prompts
    .filter(({ tokens }) => tokens > COSTLY_PROMPT_TOKENS)
    .map(
      ({ brewer, path, tokens }) =>
        `${path}: the brewer "${brewer}" has a prompt of about ${tokens} tokens before its other inputs, above ${COSTLY_PROMPT_TOKENS}`,
    ),
  ...catalog.brewers
    .filter(({ name, path }) => !defaults.includes(path) && !catalog.named.brewers.has(name))
    .map(({ name, path }) => `${path}: no recipe names the brewer "${name}"`),
  ...catalog.lenses
    .filter(({ name, path }) => !defaults.includes(path) && !catalog.named.lenses.has(name))
    .map(({ name, path }) => `${path}: no recipe step or brewer names the lens "${name}"`),
];

/**
 * Whether each repository's test line saves a test report, when a recipe proves its tests red:
 * read from the line on this platform, never run. A runner Foedrum knows without a
 * report is an optional problem; one it does not know, a notice.
 */
const testLinesOf = (
  config: BreweryConfig,
  testFirst: readonly string[],
  platform: NodeJS.Platform,
): { problems: Problem[]; notices: string[] } => {
  const problems: Problem[] = [];
  const notices: string[] = [];
  if (testFirst.length === 0) return { problems, notices };
  const named = `${testFirst.length === 1 ? 'recipe' : 'recipes'} ${testFirst.join(', ')}`;
  for (const [repo, { checks }] of Object.entries(config.repositories)) {
    if (checks.test === null) continue;
    const line = commandLine(checks.test, platform);
    const read = readTestLine(line);
    if (read.runner === undefined) {
      notices.push(
        `the test line of ${repo} (${line}): Foedrum does not know its test runner, so it cannot tell whether it saves a test report; the survey of the first test-first order checks it`,
      );
    } else if (!read.saves) {
      const use = read.withReport === undefined ? [] : [`use the test line "${read.withReport}"`];
      problems.push({
        required: false,
        what: `the test line of ${repo} saves no test report, which ${named} ${testFirst.length === 1 ? 'proves its' : 'prove their'} tests with`,
        fix: [...use, ...read.advice].join('; '),
      });
    }
  }
  return { problems, notices };
};

// The recipe and brewer files, when doctor read them: files that do not load stop every command
// that needs recipes, with this same line. With a foedrum.jsonc to read the Brewery by, every file
// the brew setup refuses is a problem, with the setup's line.
const recipesOf = ({
  brewery,
  config,
  models,
  platform,
}: DoctorFacts): {
  problems: Problem[];
  defaults?: string[];
  prompts?: PromptSize[];
  notices?: string[];
  steps?: (recipe: string, stepId: string) => StepInUse | undefined;
  /** The model levels the recipes' brewer steps name. */
  levels?: ModelLevel[];
} => {
  if (brewery === undefined) return { problems: [] };
  const read = config === undefined ? undefined : readJsonc(config, BreweryConfig);
  const settings = read?.valid ? read.value : undefined;
  const loaded = loadRecipes(brewery, settings?.turnedOff, rolesOf(settings));
  const replacements = replacedDefaults(brewery).map(({ own, replaced }) =>
    replacementNotice(own, replaced),
  );
  const refused: string[] = [];
  if (config !== undefined) {
    breweryFileProblems(read?.valid ? read.value : undefined, { models, brewery }, loaded, refused);
  }
  // The setup's lines are `<what>: <fix>`, which the report prints as one problem.
  const files = refused.map((line) => {
    const colon = line.indexOf(': ');
    return { required: true, what: line.slice(0, colon), fix: line.slice(colon + 2) };
  });
  if (loaded.valid) {
    const prompts = promptSizes(loaded.catalog);
    const lines = read?.valid
      ? testLinesOf(read.value, loaded.testFirst, platform)
      : { problems: [], notices: [] };
    // No built-in timer opens a learning or a cleanup issue: a schedules entry does.
    const unscheduled: Problem[] = read?.valid
      ? missingSchedules(read.value.schedules ?? [], loaded.duties).map((missing) => ({
          required: false,
          ...missing,
        }))
      : [];
    return {
      problems: [...files, ...lines.problems, ...unscheduled],
      defaults: [...loaded.defaults],
      prompts,
      notices: [
        ...catalogNotices(loaded.catalog, loaded.defaults, prompts),
        ...replacements,
        ...lines.notices,
      ],
      levels: loaded.catalog.stepLevels.map(({ model }) => model),
      steps: (recipe, stepId) => {
        const step = loaded.brewers.find(recipe, stepId)?.brewer;
        return step === undefined
          ? undefined
          : { brewer: step.name, level: step.model, effort: step.effort };
      },
    };
  }
  return {
    problems: [
      ...files,
      { required: true, what: INVALID_RECIPES, fix: loaded.problems.join('; ') },
    ],
    notices: replacements,
  };
};

// A rule file's path, its refusal and git's answer hold text someone else wrote: each is kept on
// its line.
const houseYeastOf = ({ houseYeast }: DoctorFacts) => {
  const shown = (text: string): string => oneLine(printable(text));
  return {
    problems: (houseYeast?.invalid ?? []).map(({ repo, path, reason }) => ({
      required: false,
      what: `invalid house-yeast rule file ${shown(path)}${repo === undefined ? '' : ` of ${repo}`}`,
      fix: `no brewer is given it until it is fixed (${shown(reason)})`,
    })),
    notices: (houseYeast?.unread ?? []).map(shown),
  };
};

/** Each repository whose tasted npm bumps read Not ready because the default run starts nothing. */
const systemRunProblems = ({ systemMap = [] }: DoctorFacts): Problem[] =>
  systemMap
    .filter(({ nothingToStart }) => nothingToStart === true)
    .map(({ repo, base }) => ({
      required: false,
      what: `${repo} names no systemRun, and npm start finds nothing to start at the root of ${base}, so each npm Dependabot bump of it that Foedrum tastes reads Not ready`,
      fix: 'add "systemRun" to its entry in foedrum.jsonc, such as { "command": "npm run demo" }: a command that uses the system and ends, or a "start" line that starts it; a start script in its package.json does too',
    }));

/** The effective isolation level and what to do about it. */
const isolationOf = ({ platform, kernelRelease, tools }: DoctorFacts) => {
  const level = (
    isolation: Diagnosis['isolation'],
    advice: string[] = [],
    problems: Problem[] = [],
  ) => ({
    isolation,
    advice,
    problems,
  });
  switch (platform) {
    case 'darwin':
      return level({ level: 'sandboxed', why: 'macOS Seatbelt' }, [SANDBOXED_ADVICE]);
    case 'win32':
      return level(
        { level: 'permissions only', why: 'native Windows has no sandbox for shell commands' },
        [WSL2_ADVICE, wsl2Sandbox(true)],
      );
    case 'linux': {
      // WSL 1 runs Linux programs on the Windows kernel, which has no bubblewrap; WSL 2 has. WSL 1
      // reports a release such as 4.4.0-19041-Microsoft; WSL 2 kernels say microsoft-standard,
      // and later also WSL2.
      const wsl = /microsoft/i.test(kernelRelease);
      if (wsl && !/microsoft-standard|wsl2/i.test(kernelRelease)) {
        return level({ level: 'permissions only', why: 'WSL 1 has no sandbox' }, [
          WSL2_ADVICE,
          wsl2Sandbox(false),
        ]);
      }
      const missing: Problem[] = [];
      if (tools.bwrap === undefined) {
        missing.push({
          required: false,
          what: 'bubblewrap (bwrap) not found',
          fix: 'install bubblewrap for the sandboxed level',
        });
      }
      if (tools.socat === undefined) {
        missing.push({
          required: false,
          what: 'socat not found',
          fix: 'install socat for the sandboxed level',
        });
      }
      if (missing.length > 0) {
        return level(
          { level: 'permissions only', why: `the sandbox needs ${SANDBOX_TOOLS}` },
          [permissionsOnlyAdvice(`On the sandboxed level (${SANDBOX_TOOLS})`)],
          missing,
        );
      }
      return level({ level: 'sandboxed', why: wsl ? `WSL2, ${SANDBOX_TOOLS}` : SANDBOX_TOOLS }, [
        SANDBOXED_ADVICE,
      ]);
    }
    default:
      return level({ level: 'permissions only', why: `no sandbox on ${platform}` }, [
        permissionsOnlyAdvice(undefined),
      ]);
  }
};

/** What doctor reports for the facts; `ok` when nothing required is missing. */
export const diagnose = (facts: DoctorFacts): Diagnosis => {
  const { tools } = facts;
  const { isolation, advice: levelAdvice, problems: sandboxProblems } = isolationOf(facts);
  const advice =
    facts.platform === 'linux' && facts.restrictsUserns === true
      ? [...levelAdvice, USERNS_ADVICE]
      : levelAdvice;
  const recipes = recipesOf(facts);
  const houseYeast = houseYeastOf(facts);
  const notices =
    houseYeast.notices.length === 0
      ? recipes.notices
      : [...(recipes.notices ?? []), ...houseYeast.notices];
  const read = facts.config === undefined ? undefined : readJsonc(facts.config, BreweryConfig);
  // The setup's own rule: the agent foedrum.jsonc names, else Foedrum's default. Only an agent
  // doctor read whole counts: a file it could not read may set another address.
  const { name: agent, agent: inUse } = agentInUse(
    facts.config,
    facts.models,
    facts.brewery?.defaults?.models,
    facts.modelsUnreadable,
  );
  const levels = levelsInUse(recipes.levels ?? [], read?.valid ? read.value : undefined, agent);
  const checks = inUse === undefined ? undefined : agentChecks(agent, inUse, levels, facts);
  const problems: Problem[] = [
    ...(isTooOld(facts.node)
      ? [
          {
            required: true,
            what: `node ${facts.node} is too old`,
            fix: 'install Node 24.15 or later',
          },
        ]
      : []),
    ...(tools.npm === undefined
      ? [
          {
            required: false,
            what: 'npm not found',
            fix: 'Foedrum is installed and updated with npm, which comes with Node',
          },
        ]
      : []),
    ...gitProblems(tools.git),
    ...githubProblems(facts),
    // The agent's own line names it, so it stands for the plain one where it is known.
    ...(checks?.notInstalled === true
      ? []
      : requiredProblems(
          'claude',
          tools.claude,
          'install Claude Code, https://code.claude.com/docs/en/setup',
        )),
    ...(checks?.problems ?? []),
    // Optional: only a Lab tech's step needs it, and it stops there with the same line.
    ...(tools['agent-browser'] === undefined
      ? [
          {
            required: false,
            what: 'agent-browser not found',
            fix: AGENT_BROWSER_INSTALL,
          },
        ]
      : []),
    ...jobObjectProblems(facts),
    ...configProblems(facts),
    ...(facts.modelsUnreadable === undefined
      ? []
      : [
          {
            required: true,
            what: 'models.jsonc cannot be read',
            fix: `make it a file Foedrum can read, or remove it (${oneLine(printable(facts.modelsUnreadable))})`,
          },
        ]),
    ...envLoginProblems(agent, inUse?.settings),
    ...recipes.problems,
    ...houseYeast.problems,
    ...systemRunProblems(facts),
    ...sandboxProblems,
    ...stackProblems(facts),
  ];
  const setupNetwork = setupNetworkLine(facts);
  const tasting = tastingLine(facts, recipes.steps, agent);
  const ignoredVariables = ignoredVariablesLine(facts.ignoredVariables);
  const address = environmentVariable(
    agentEnv(inUse?.settings),
    'ANTHROPIC_BASE_URL',
    facts.platform,
  );
  const modelTraffic = modelTrafficLine(agent, address);
  const testGates = read?.valid
    ? Object.entries(read.value.repositories).map(
        ([repo, { checks }]) => `- ${testGateOf(repo, checks, facts.platform)}`,
      )
    : [];
  const checkConcurrency = !read?.valid
    ? undefined
    : read.value.checkConcurrency === undefined
      ? 'Check steps at once: no cap (checkConcurrency unset)'
      : `Check steps at once: at most ${read.value.checkConcurrency} (checkConcurrency)`;
  return {
    tools: [
      { name: 'node', version: facts.node, path: undefined },
      toolLine('npm', tools.npm),
      toolLine('git', tools.git),
      toolLine('gh', tools.gh),
      toolLine('claude', tools.claude),
      // The sandbox's own tools matter on Linux only.
      ...(facts.platform === 'linux'
        ? [toolLine('bwrap', tools.bwrap), toolLine('socat', tools.socat), stackLine(facts)]
        : []),
    ],
    ...(setupNetwork === undefined ? {} : { setupNetwork }),
    ...(ignoredVariables === undefined ? {} : { ignoredVariables }),
    ...(modelTraffic === undefined ? {} : { modelTraffic }),
    ...(read?.valid ? { agent: agentLine(agent, facts.tasting?.used.at(-1)?.agent) } : {}),
    isolation,
    advice,
    ...(checks === undefined ? {} : { agentLines: checks.lines, startNotes: checks.startNotes }),
    problems,
    ...(recipes.defaults === undefined ? {} : { defaults: recipes.defaults }),
    ...(read?.valid && read.value.turnedOff ? { turnedOff: read.value.turnedOff } : {}),
    ...(recipes.prompts === undefined ? {} : { prompts: recipes.prompts }),
    ...(notices === undefined ? {} : { notices }),
    ...(facts.denylist === undefined ? {} : { denylist: facts.denylist }),
    ...(facts.keepAwake === undefined ? {} : { keepAwake: facts.keepAwake }),
    ...(facts.notify === undefined ? {} : { notify: facts.notify }),
    ...(tasting === undefined ? {} : { tasting }),
    ...(facts.slowLoop === undefined
      ? {}
      : { serve: `Serve: ${lastSlowLoopLine(facts.slowLoop)}` }),
    ...(facts.systemMap === undefined || facts.systemMap.length === 0
      ? {}
      : { systemMap: systemMapLines(facts.systemMap) }),
    ...(testGates.length === 0 ? {} : { testGates }),
    ...(checkConcurrency === undefined ? {} : { checkConcurrency }),
    ok: problems.every((problem) => !problem.required),
  };
};

// Whether the local gate's denylist is set, and where: never its words or how many.
const denylistLine = (denylist: DenylistFact): string => {
  switch (denylist.kind) {
    case 'set':
      return `Denylist: ${denylist.path} (the local gate blocks its words in what git push and gh send)`;
    case 'none':
      return `Denylist: none (optional; the local gate reads FOEDRUM_DENYLIST or ${denylist.path})`;
    case 'unreadable':
      return `Denylist: ${denylist.path} cannot be read (${denylist.why}); the local gate blocks every push and every gh text until it can`;
    default: {
      const unknown: never = denylist;
      throw new Error(`unknown denylist state ${JSON.stringify(unknown)}`);
    }
  }
};

/**
 * The agent every brewer step runs on, then the agent of the last run the event log holds, which
 * can differ right after a switch; it never shows claude's login.
 */
const agentLine = (agent: string, lastRun: string | undefined): string =>
  `Agent: ${agent} (every brewer step runs on it; its tasted list is the one below)${
    lastRun === undefined ? '' : `; last run: ${lastRun}`
  }`;

// A Brewery has no docs/ of Foedrum's, so the page is named by its address.
const EVALUATION_PAGE =
  'https://github.com/EdwinBekaert/foedrum/blob/main/docs/design/evaluation.md';

/**
 * What could be tasted next, in one line, from the models brewer attempts reported and the merged
 * tasted list of the agent `agent`; none when doctor read no event log or the recipes do not load.
 */
const tastingLine = (
  facts: DoctorFacts,
  steps: ((recipe: string, stepId: string) => StepInUse | undefined) | undefined,
  agent: string,
): string | undefined => {
  const { tasting } = facts;
  if (tasting === undefined || steps === undefined) return undefined;
  if (tasting.unreadable !== undefined) {
    return `Tasting: the event log cannot be read (${oneLine(printable(tasting.unreadable))}).`;
  }
  if (tasting.olderSchema !== undefined) {
    return `Tasting: the event log is in an older format (schema version ${tasting.olderSchema}); the next \`foedrum brew\` or \`foedrum serve\` upgrades it.`;
  }
  if (facts.modelsUnreadable !== undefined) {
    return `Tasting: models.jsonc cannot be read (${oneLine(printable(facts.modelsUnreadable))}).`;
  }
  const problems: string[] = [];
  const agents = mergedModels(facts.models, facts.brewery?.defaults?.models, problems);
  if (agents === undefined) return `Tasting: ${oneLine(printable(problems.join('; ')))}`;
  const { untasted, cheaper } = tastingSuggestions({
    attempts: tasting.used,
    stepOf: steps,
    // An agent no models.jsonc defines is a required problem of its own: nothing is tasted on it.
    tasted: agentOf(agents, agent)?.tasted ?? [],
    now: tasting.at,
  });
  if (untasted.length === 0 && cheaper.length === 0) {
    // Only an attempt whose step today's recipes have was held against the tasted list.
    const read = tasting.used.some(
      ({ recipe, stepId, deadlineAt }) =>
        isRecent(deadlineAt, tasting.at) && steps(recipe, stepId) !== undefined,
    );
    return read
      ? `Tasting: every model in use in the last ${TASTING_DAYS} days was tasted, and no step has a cheaper level to taste.`
      : `Tasting: no brewer attempt in the last ${TASTING_DAYS} days to read.`;
  }
  return `Tasting: ${suggestionWords({ untasted, cheaper })}; ${EVALUATION_PAGE} says how a Flight tastes ${
    untasted.length + cheaper.length === 1 ? 'it' : 'them'
  }.`;
};

// "a", "a and b", "a, b and c".
const andList = (words: readonly string[]): string =>
  words.length <= 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;

// The two kinds of suggestion in words; a model id is claude's, kept on its line.
const suggestionWords = ({ untasted, cheaper }: TastingSuggestions): string => {
  const parts: string[] = [];
  if (untasted.length > 0) {
    const named = untasted
      .map(({ model, brewers }) => `${oneLine(printable(model))} for ${andList(brewers)}`)
      .join(', ');
    parts.push(
      `${untasted.length} ${untasted.length === 1 ? 'model in use was' : 'models in use were'} never tasted (${named})`,
    );
  }
  if (cheaper.length > 0) {
    const named = cheaper.map(({ brewer, recipe, to }) => `${brewer} in ${recipe} on ${to}`);
    parts.push(
      `${cheaper.length} ${cheaper.length === 1 ? 'step' : 'steps'} may do on a cheaper level (${named.join(', ')})`,
    );
  }
  return parts.join(' and ');
};

const keepAwakeLine = (mechanism: AwakeMechanism): string => {
  const off = 'while an attempt runs (keepAwake: false turns it off)';
  switch (mechanism.kind) {
    case 'SetThreadExecutionState':
      return `Keep awake: SetThreadExecutionState through ${mechanism.program} ${off}`;
    case 'caffeinate':
    case 'systemd-inhibit':
      return `Keep awake: ${mechanism.kind} at ${mechanism.program} ${off}`;
    case 'none':
      return `Keep awake: none (${mechanism.why}); the machine may sleep while an attempt runs`;
    default: {
      const unknown: never = mechanism;
      throw new Error(`unknown keep-awake mechanism ${JSON.stringify(unknown)}`);
    }
  }
};

const notifyLines: Record<NonNullable<DoctorFacts['notify']>, string> = {
  set: 'Notify: set (foedrum notify --test sends an example)',
  'not set': 'Notify: not set (name a command as "notify" in .foedrum/local.jsonc)',
  unreadable: 'Notify: unknown, since .foedrum/local.jsonc cannot be read',
};

/** The report `foedrum doctor` prints. */
export const formatDiagnosis = ({
  tools,
  setupNetwork,
  ignoredVariables,
  modelTraffic,
  agent,
  isolation,
  advice,
  agentLines = [],
  problems,
  defaults,
  turnedOff = {},
  prompts = [],
  notices = [],
  denylist,
  keepAwake,
  notify,
  tasting,
  serve,
  systemMap = [],
  testGates = [],
  checkConcurrency,
  ok,
}: Diagnosis): string => {
  const lines = [
    'Foedrum doctor',
    '',
    ...columns(
      tools.map(({ name, version, path }) => [
        name,
        version ?? (path === undefined ? 'missing' : 'unknown'),
        path ?? '',
      ]),
    ),
    '',
    ...(setupNetwork === undefined ? [] : [setupNetwork]),
    ...(ignoredVariables === undefined ? [] : [ignoredVariables]),
    ...(modelTraffic === undefined ? [] : [modelTraffic]),
    ...(agent === undefined ? [] : [agent]),
    `Isolation: ${isolation.level} (${isolation.why})`,
    ...advice.map((line) => `  ${line}`),
    ...agentLines,
    ...(defaults === undefined
      ? []
      : [
          defaults.length === 0
            ? 'Defaults in use: none'
            : `Defaults in use: ${defaults.join(', ')} (a Brewery file of the same name replaces one${
                defaults.includes('defaults/models.jsonc')
                  ? '; models.jsonc merges over defaults/models.jsonc entry by entry'
                  : ''
              })`,
        ]),
    ...turnedOffLines(turnedOff),
    ...(denylist === undefined ? [] : [denylistLine(denylist)]),
    ...(keepAwake === undefined ? [] : [keepAwakeLine(keepAwake)]),
    ...(notify === undefined ? [] : [notifyLines[notify]]),
    ...(checkConcurrency === undefined ? [] : [checkConcurrency]),
    ...(tasting === undefined ? [] : [tasting]),
    ...(serve === undefined ? [] : [serve]),
    '',
  ];
  if (prompts.length > 0) {
    lines.push(
      'Brewer prompts (instructions and lens inputs):',
      ...columns(
        prompts.map(({ brewer, path, bytes, tokens }) => [
          brewer,
          path,
          `${bytes} bytes`,
          `~${tokens} tokens`,
        ]),
      ),
      '',
    );
  }
  if (systemMap.length > 0) {
    lines.push("System map (the planners' repositories input):", ...systemMap, '');
  }
  if (testGates.length > 0) {
    lines.push('Tests (the check step and the full gate):', ...testGates, '');
  }
  if (problems.length > 0) {
    lines.push(
      'Problems:',
      ...problems.map(
        ({ required, what, fix }) => `  ${what}${required ? ' (required)' : ''}: ${fix}`,
      ),
      '',
    );
  }
  if (notices.length > 0) lines.push('Notices:', ...notices.map((notice) => `  ${notice}`), '');
  lines.push(
    !ok
      ? 'Foedrum cannot run brewers until the required problems are fixed.'
      : problems.length > 0
        ? 'Foedrum can run; the problems above are optional.'
        : 'Foedrum has everything it needs.',
  );
  return `${lines.join('\n')}\n`;
};
