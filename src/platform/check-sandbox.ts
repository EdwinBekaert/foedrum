// The OS sandbox a check step's command line runs in (docs/design/checks/sandbox.md): bwrap on
// Linux and WSL2, sandbox-exec on macOS, with no network, the home folder hidden and writes only in
// the worktree and a temporary folder; a repository's setup keeps the network. A process runner
// that wraps another, so the deadline, the stop and the output limit stay the process runner's.

import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, posix, resolve } from 'node:path';
import type { Duplex } from 'node:stream';
import { messageOf } from './errors.ts';
import { resolveExecutable } from './executables.ts';
import { samePath } from './paths.ts';
import type { ExecOptions, ExecProcess, ExecResult } from './processes.ts';
import { realPath as realPathOf } from './real-path.ts';
import { removeTree } from './remove.ts';

/** The paths a check's sandbox is built from, all real paths. */
export interface CheckSandboxPaths {
  /** The home folder, hidden. */
  home: string;
  /** The attempt's worktree: the only folder the check writes, besides a temporary one. */
  worktree: string;
  /** The repository the worktree's `.git` file names, read-only; undefined when it names none. */
  gitDir: string | undefined;
  /**
   * The object stores that repository borrows through its alternates, read-only: the clone's, for a
   * worktree of Foedrum's own git directory, and the user's clone's, for a managed clone.
   */
  borrowed?: readonly string[];
}

/** What a sandbox keeps of the machine beyond a check's: the network, for a setup. */
interface SandboxKeeps {
  network?: boolean;
}

/** How many object stores the worktree's repository borrows, each a `BORROWED_<n>`. */
interface Borrowed {
  borrowed?: number;
}

/**
 * The profile every check runs under on macOS, its paths given as parameters (`-D`): `parents`
 * folders above the worktree and its repository in the home folder, as `PARENT_<n>`, whose
 * metadata a check may read, since node stats each folder above a file it loads. Without its
 * denial of the network for a setup.
 */
export const seatbeltProfile = (
  parents: number,
  { network = false, borrowed = 0 }: SandboxKeeps & Borrowed = {},
): string => {
  const stores = Array.from({ length: borrowed }, (_, n) => ` (subpath (param "BORROWED_${n}"))`);
  const literals = Array.from({ length: parents }, (_, n) => `(literal (param "PARENT_${n}"))`);
  return [
    '(version 1)',
    '(allow default)',
    // network* covers Unix sockets too, such as launchd's ssh-agent under /private/tmp: a setup
    // keeps IP and the resolver's socket only.
    ...(network
      ? [
          '(deny network-outbound (remote unix-socket))',
          '(allow network-outbound (remote unix-socket (path-literal "/private/var/run/mDNSResponder")))',
        ]
      : ['(deny network*)']),
    // The Keychain's service, where gh keeps its login on macOS.
    '(deny mach-lookup (global-name "com.apple.SecurityServer"))',
    // launchd and LaunchServices start what they are asked to outside the sandbox.
    '(deny job-creation)',
    '(deny lsopen)',
    '(deny appleevent-send)',
    '(deny mach-lookup (global-name "com.apple.coreservices.launchservicesd"))',
    '(deny file-write*)',
    // Its output and terminal too, as bwrap's own /dev allows.
    '(allow file-write* (subpath (param "WORKTREE")) (subpath (param "TEMP")) (literal "/dev/null") (literal "/dev/stdout") (literal "/dev/stderr") (literal "/dev/tty") (regex #"^/dev/fd/"))',
    '(deny file-read* (subpath (param "HOME")))',
    // A later rule wins: the worktree and its repository may sit in the home folder.
    ...(parents === 0 ? [] : [`(allow file-read-metadata ${literals.join(' ')})`]),
    '(allow file-read* (subpath (param "WORKTREE")) (subpath (param "GIT_DIR")))',
    ...(borrowed === 0 ? [] : [`(allow file-read*${stores.join('')})`]),
    '',
  ].join('\n');
};

/** The folders from `home` down to each of `paths`, each once; none for a path outside it. */
const foldersAbove = (home: string, paths: readonly string[]): string[] => {
  const inHome = (folder: string) => {
    const path = posix.relative(home, folder);
    return path !== '..' && !path.startsWith('../');
  };
  const folders = new Set<string>();
  for (const path of paths) {
    const above: string[] = [];
    for (let folder = posix.dirname(path); inHome(folder); folder = posix.dirname(folder)) {
      above.unshift(folder);
      if (folder === posix.dirname(folder)) break;
    }
    for (const folder of above) folders.add(folder);
  }
  return [...folders];
};

/** Whether check steps run without an OS sandbox here: on native Windows only. */
export const checksRunUnsandboxed = (platform: NodeJS.Platform): boolean => platform === 'win32';

/**
 * WSL 1 runs Linux programs on the Windows kernel, which has no bubblewrap; WSL 2 has. WSL 1 reports
 * a release such as 4.4.0-19041-Microsoft; WSL 2 kernels say microsoft-standard, and later also WSL2.
 */
export const isWsl1 = (kernelRelease: string): boolean =>
  /microsoft/i.test(kernelRelease) && !/microsoft-standard|wsl2/i.test(kernelRelease);

/**
 * Whether the machine is at the sandboxed level of docs/design/platform/isolation.md, whatever
 * agent runs: what the head of a claimed pull request waits for. socat counts although the checks'
 * sandbox starts without it, since the level is the machine's as a whole.
 */
export const machineSandboxed = ({
  platform,
  kernelRelease,
  tools,
}: {
  platform: NodeJS.Platform;
  kernelRelease: string;
  tools: { bwrap?: unknown; socat?: unknown };
}): boolean =>
  platform === 'darwin' ||
  (platform === 'linux' &&
    !isWsl1(kernelRelease) &&
    tools.bwrap !== undefined &&
    tools.socat !== undefined);

/** Where sandbox-exec is on macOS: by its full path, never looked up. */
export const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

const throughSh = (line: string) => ['/bin/sh', '-c', line];

/** Where Linux keeps the resolver's address list, often a link into /run. */
const RESOLV_CONF = '/etc/resolv.conf';

/** Where systemd-resolved lists its real upstream servers, behind the stub /etc/resolv.conf names. */
const SYSTEMD_RESOLV_CONF = '/run/systemd/resolve/resolv.conf';

/**
 * The descriptors a setup's bwrap gets: it writes its child's pid to the first, its
 * child waits for a byte on the second, and it reads the resolver's file from the third.
 */
const INFO_FD = 3;
const BLOCK_FD = 4;
const RESOLVER_FD = 5;

/**
 * The setup namespace's addresses under either stack: its own, never the host's, the
 * stack's gateway, and the stack's resolver, which slirp4netns answers and pasta forwards to the
 * host's.
 */
const NAMESPACE_ADDRESS = '10.0.2.100';
const NAMESPACE_GATEWAY = '10.0.2.2';
const NAMESPACE_DNS = '10.0.2.3';

/**
 * A setup's /dev, without devpts. For `--dev /dev`, bwrap maps the user to root in one
 * user namespace to mount devpts and nests a second one to map back, and the network namespace
 * belongs to the outer one, which no stack can join. So a setup has no pseudo-terminal.
 */
const SETUP_DEV = [
  ...['--tmpfs', '/dev'],
  ...['null', 'zero', 'full', 'random', 'urandom', 'tty'].flatMap((node) => [
    '--dev-bind',
    `/dev/${node}`,
    `/dev/${node}`,
  ]),
  ...['--tmpfs', '/dev/shm'],
  ...['--symlink', '/proc/self/fd', '/dev/fd'],
  ...['stdin', 'stdout', 'stderr'].flatMap((name, fd) => [
    '--symlink',
    `/proc/self/fd/${fd}`,
    `/dev/${name}`,
  ]),
];

/**
 * bwrap's arguments that run `line` through `/bin/sh` in the sandbox. With the network kept, a
 * network namespace of its own that a user-mode network stack joins once bwrap has told its
 * child's pid, the line waiting for it, a /dev without devpts, and the stack's resolver's file at
 * `resolver`, the real path of /etc/resolv.conf, read-only.
 */
export function bwrapArgs(
  { home, worktree, gitDir, borrowed = [] }: CheckSandboxPaths,
  line: string,
  { network = false, resolver = RESOLV_CONF }: SandboxKeeps & { resolver?: string } = {},
): string[] {
  const fd = String;
  // In this order: bwrap applies its filesystem options as given, so the worktree goes over the
  // hidden home it may sit in.
  return [
    '--die-with-parent',
    '--unshare-pid',
    '--new-session',
    '--unshare-net',
    ...(network ? ['--info-fd', fd(INFO_FD), '--block-fd', fd(BLOCK_FD)] : []),
    ...['--ro-bind', '/', '/'],
    ...(network ? SETUP_DEV : ['--dev', '/dev']),
    ...['--proc', '/proc'],
    // /run holds the user's D-Bus socket, through which the Secret Service hands out logins.
    ...['--tmpfs', '/tmp', '--tmpfs', '/run', '--tmpfs', home],
    // After /run is hidden, so a link into it finds the file.
    ...(network ? ['--ro-bind-data', fd(RESOLVER_FD), resolver] : []),
    ...(gitDir === undefined ? [] : ['--ro-bind', gitDir, gitDir]),
    ...borrowed.flatMap((store) => ['--ro-bind', store, store]),
    ...['--bind', worktree, worktree, '--chdir', worktree],
    ...['--setenv', 'TMPDIR', '/tmp'],
    ...throughSh(line),
  ];
}

/** sandbox-exec's arguments that run `line` through `/bin/sh` under `seatbeltProfile`. */
export function seatbeltArgs(
  { home, worktree, gitDir, borrowed = [], temp }: CheckSandboxPaths & { temp: string },
  line: string,
  keeps: SandboxKeeps = {},
): string[] {
  // Parameters, never written into the profile, so no character in a path can change it.
  const parameters = { HOME: home, WORKTREE: worktree, GIT_DIR: gitDir ?? worktree, TEMP: temp };
  const parents = foldersAbove(home, [
    worktree,
    ...(gitDir === undefined ? [] : [gitDir]),
    ...borrowed,
  ]);
  return [
    ...Object.entries(parameters).flatMap(([key, value]) => ['-D', `${key}=${value}`]),
    ...borrowed.flatMap((store, n) => ['-D', `BORROWED_${n}=${store}`]),
    ...parents.flatMap((folder, n) => ['-D', `PARENT_${n}=${folder}`]),
    ...['-p', seatbeltProfile(parents.length, { ...keeps, borrowed: borrowed.length })],
    ...throughSh(line),
  ];
}

/** A temporary folder per check on macOS: made before it, removed after it. */
export interface TempFolders {
  make: () => string;
  remove: (path: string) => Promise<void>;
}

const systemTemp: TempFolders = {
  make: () => mkdtempSync(join(tmpdir(), 'foedrum-check-')),
  remove: removeTree,
};

/**
 * The repository a worktree's `.git` file names: a linked worktree's record sits in
 * `<repository>/worktrees/<name>`, and git reads the repository too. Only when that record's
 * `gitdir` file names the worktree's `.git` back: a check writes its worktree, `.git` included, and
 * must not name the home folder or /run for a later check's sandbox to let in.
 * Undefined otherwise.
 */
export const worktreeGitDir = (worktree: string): string | undefined => {
  try {
    const text = readFileSync(join(worktree, '.git'), 'utf8');
    const named = /^gitdir: (.+)$/m.exec(text)?.[1]?.trim();
    if (named === undefined) return undefined;
    const record = resolve(worktree, named);
    if (basename(dirname(record)) !== 'worktrees') return undefined;
    // Written by git outside the worktree, where no check writes.
    const back = readFileSync(join(record, 'gitdir'), 'utf8').trim();
    // As real paths: git records the real one, serve may name the worktree through a link.
    const same = samePath(realPathOf(resolve(record, back)), realPathOf(join(worktree, '.git')));
    return same ? dirname(dirname(record)) : undefined;
  } catch {
    // No file, or a folder: a repository inside the worktree, which is bound anyway.
    return undefined;
  }
};

/**
 * The object stores a repository's `objects/info/alternates` names, a relative one against its
 * `objects`; none without the file.
 */
export const borrowedStores = (repository: string): string[] => {
  const objects = join(repository, 'objects');
  let text: string;
  try {
    text = readFileSync(join(objects, 'info', 'alternates'), 'utf8');
  } catch {
    // None: the repository has its own objects only.
    return [];
  }
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
    .map((line) => resolve(objects, line));
};

/**
 * Whether a repository's real path is a `.git` directory directly in one of `roots`, each read by
 * its real path, for `borrowsFrom`: Foedrum's own git directories. Nothing deeper holds, since a
 * merged tree's worktree, `<uuid>.tree` beside its directory, is its check's to write.
 */
export const insideFolders =
  (roots: readonly string[], realPath: (path: string) => string) =>
  (realRepository: string): boolean =>
    basename(realRepository).endsWith('.git') &&
    roots.some((root) => samePath(dirname(realRepository), realPath(root)));

/** The git directory of a user's clone: its `.git`, the folder its `.git` file names, or a bare one. */
const gitDirOfClone = (clone: string): string => {
  const dotGit = join(clone, '.git');
  if (!existsSync(dotGit)) return clone;
  if (statSync(dotGit).isDirectory()) return dotGit;
  const named = /^gitdir: (.+)$/m.exec(readFileSync(dotGit, 'utf8'))?.[1]?.trim();
  return named === undefined ? dotGit : resolve(clone, named);
};

/** A repository made with `git clone --reference`, and the user's clone it borrows from. */
export interface LentClone {
  repository: string;
  clone: string;
}

/**
 * The object store the configuration lets a repository, named by its real path, borrow: its user's
 * clone's, for `lentTo`; undefined for any other.
 */
export const lentStores =
  (lent: readonly LentClone[], realPath: (path: string) => string) =>
  (realRepository: string): string | undefined => {
    const found = lent.find(({ repository }) => samePath(realPath(repository), realRepository));
    return found === undefined ? undefined : realPath(join(gitDirOfClone(found.clone), 'objects'));
  };

export interface SandboxedChecksOptions {
  /** The process runner the sandbox is started through. */
  exec: ExecProcess;
  /** The clock, in milliseconds, that a setup's second run takes its time left from. */
  now?: () => number;
  /** Default this process's. */
  platform?: NodeJS.Platform;
  /** Default `os.homedir()`. */
  home?: string;
  /** bwrap's path, or undefined when it is not on the Cellar's PATH. */
  findBwrap?: () => string | undefined;
  /** Whether sandbox-exec is at SANDBOX_EXEC. */
  hasSandboxExec?: () => boolean;
  /** Default `realPath`. */
  realPath?: (path: string) => string;
  /** The repository a worktree's `.git` file names, or undefined. */
  gitDirOf?: (worktree: string) => string | undefined;
  /** The object stores a repository borrows; default `borrowedStores`. */
  borrowedOf?: (repository: string) => readonly string[];
  /**
   * Whether the sandbox binds the stores the repository at this real path borrows: one in a folder
   * Foedrum alone writes. Default none.
   */
  borrowsFrom?: (realRepository: string) => boolean;
  /**
   * The real path of the object store the configuration lets the repository at this real path
   * borrow, bound when that repository names it. Default none.
   */
  lentTo?: (realRepository: string) => string | undefined;
  /** Default folders under `os.tmpdir()`. */
  temp?: TempFolders;
  /** Whether the sandbox keeps the network, as a repository's setup needs. */
  network?: boolean;
  /**
   * Where a user-mode network stack is on the Cellar's PATH, or undefined; default
   * `resolveExecutable`.
   */
  findStackTool?: (name: NetworkStackTool) => string | undefined;
  /**
   * The host's /etc/resolv.conf, or undefined when it cannot be read, for whether pasta can forward
   * the setup's resolver; default read from the file.
   */
  readResolvConf?: () => string | undefined;
  /**
   * systemd-resolved's /run/systemd/resolve/resolv.conf, which lists its upstream servers, or
   * undefined when it cannot be read; default read from the file.
   */
  readSystemdResolvConf?: () => string | undefined;
}

/** The user-mode network stacks a Linux setup's namespace gets the network from. */
export type NetworkStackTool = 'pasta' | 'slirp4netns';

/** A byte order mark, which a text file may start with. */
const BOM = String.fromCodePoint(0xfeff);

/** The host's /etc/resolv.conf (or the file at `path`), or undefined when it cannot be read. */
export const readResolvConfFile = (path = RESOLV_CONF): string | undefined => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    // pastaResolverGap says so, and slirp4netns comes first.
    return undefined;
  }
};

/** The addresses of a resolver file's `nameserver` lines, in order. */
const nameserversOf = (text: string): string[] =>
  Array.from(
    (text.startsWith(BOM) ? text.slice(BOM.length) : text).matchAll(/^nameserver[ \t]+(\S+)/gm),
    ([, address = '']) => address,
  );

const isLoopbackV4 = (address: string): boolean => isIPv4(address) && address.startsWith('127.');

/**
 * The upstream server pasta must forward the setup's resolver to, through `--dns-host`, or
 * undefined when it needs none: when every nameserver of /etc/resolv.conf is a loopback address
 * (systemd-resolved's stub), which pasta cannot forward to, the first IPv4 server off the loopback
 * that systemd-resolved's own file lists.
 */
export const pastaUpstream = (
  resolvConf: string | undefined,
  systemdConf: string | undefined,
): string | undefined => {
  if (resolvConf === undefined || systemdConf === undefined) return undefined;
  const hosts = nameserversOf(resolvConf);
  if (hosts.length === 0 || !hosts.every(isLoopbackV4)) return undefined;
  return nameserversOf(systemdConf).find((address) => isIPv4(address) && !isLoopbackV4(address));
};

/** How long pasta has to print its help. */
const PASTA_HELP_TIMEOUT_MS = 10_000;

/**
 * Whether what `pasta --help` printed (on stdout, or on stderr as older pasta does) names
 * `--dns-host`: pasta takes it only from its snapshot of 2024-10-30, and an older one stops at the
 * unknown option.
 */
export const namesDnsHost = (help: ExecResult): boolean => /--dns-host(?![\w-])/.test(help.output);

/**
 * Why pasta has no resolver to forward a setup's 10.0.2.3 to, or undefined when it has one: it
 * forwards to the first nameserver of the host's /etc/resolv.conf, which must be an IPv4 address
 * since pasta runs with `-4`, and a loopback one, such as systemd-resolved's stub, gave it none
 * unless `pastaUpstream` names one. `resolvConf` and `systemdConf` are undefined when their file
 * cannot be read.
 */
export const pastaResolverGap = (
  resolvConf: string | undefined,
  systemdConf: string | undefined,
): string | undefined => {
  if (pastaUpstream(resolvConf, systemdConf) !== undefined) return undefined;
  if (resolvConf === undefined) return `${RESOLV_CONF} cannot be read`;
  const first = nameserversOf(resolvConf)[0];
  if (first === undefined) return `${RESOLV_CONF} names no nameserver`;
  if (!isIPv4(first)) {
    return `${RESOLV_CONF}'s first nameserver ${first} is not an IPv4 address`;
  }
  return isLoopbackV4(first)
    ? `${RESOLV_CONF}'s first nameserver ${first} is a loopback address`
    : undefined;
};

/**
 * The stack a setup's namespace gets the network from: pasta, which isolates itself,
 * where its resolver works; else slirp4netns; else pasta with its resolver gap; undefined with
 * neither.
 */
export const setupStack = (
  found: Readonly<Record<NetworkStackTool, boolean>>,
  resolvConf: string | undefined,
  systemdConf: string | undefined,
): NetworkStackTool | undefined => {
  if (found.pasta && pastaResolverGap(resolvConf, systemdConf) === undefined) return 'pasta';
  if (found.slirp4netns) return 'slirp4netns';
  return found.pasta ? 'pasta' : undefined;
};

/**
 * Where the setup's resolver's file goes: the real path of /etc/resolv.conf, which may link into
 * the hidden /run (systemd-resolved's stub), or the path itself when it cannot be resolved.
 */
const resolverIn = (realPath: (path: string) => string): string => {
  try {
    return realPath(RESOLV_CONF);
  } catch {
    // bwrap says so under its own name when it cannot put the file there.
    return RESOLV_CONF;
  }
};

/** What a check that could not start reads: no exit code, and why. */
const unstarted = (why: string): ExecResult => {
  const output = `${why}\n`;
  return { exitCode: null, stdout: '', stderr: output, output };
};

/**
 * What bwrap says when its child fails to give the loopback its address, before the line runs.
 * With a stack, that can be a race the stack won by bringing lo up first, which gave lo the
 * address already; bwrap prints a stale errno for it.
 */
const LOOPBACK_FAILED = 'bwrap: loopback: Failed RTM_NEWADDR';
const LOOPBACK_RACE = 'likely a race in which the network stack brought lo up first';

/**
 * Whether a setup did not start because bwrap's loopback setup failed: unstarted, as
 * Foedrum reads bwrap's own failure, never a line that ran and was killed or signalled.
 */
const lostLoopbackRace = (result: ExecResult): boolean =>
  result.exitCode === null &&
  result.killed === undefined &&
  result.signal === undefined &&
  result.stderr.startsWith(LOOPBACK_FAILED);

/** What bwrap said, without the line end `unstarted` added. */
const bwrapSaid = (result: ExecResult): string => result.stderr.replace(/\n$/, '');

/** A network stack to start: its name, its path and, for pasta, the upstream server it forwards to. */
interface SetupStack {
  tool: NetworkStackTool;
  path: string;
  upstream?: string | undefined;
}

/** The arguments that attach a stack to the namespace of `pid`, closed to the host. */
const stackArgs = ({ tool, upstream }: SetupStack, pid: number): string[] => {
  switch (tool) {
    case 'pasta':
      // No gateway mapped to the host's loopback, and no port forwarded either way.
      return [
        ...['--config-net', '--quiet', '-4'],
        ...['-a', NAMESPACE_ADDRESS, '-n', '24', '-g', NAMESPACE_GATEWAY, '--no-map-gw'],
        ...['-t', 'none', '-u', 'none', '-T', 'none', '-U', 'none'],
        ...['--dns-forward', NAMESPACE_DNS],
        ...(upstream === undefined ? [] : ['--dns-host', upstream]),
        String(pid),
      ];
    case 'slirp4netns':
      // It parses the setup's packets outside bwrap's sandbox, so it runs under a seccomp filter;
      // one that refuses it does not start. Not --enable-sandbox, which needs uid 0 in the setup's
      // user namespace, where bwrap maps the Cellar's uid to itself.
      return [
        ...['--configure', '--mtu=65520', '--disable-host-loopback', '--enable-seccomp'],
        ...['--ready-fd=3', '--exit-fd=4'],
        ...[String(pid), 'tap0'],
      ];
    default: {
      const never: never = tool;
      throw new Error(`no network stack ${String(never)}`);
    }
  }
};

/** The pid bwrap writes on its `--info-fd`, or undefined when it writes none it can be read by. */
const childPid = (info: Duplex): Promise<number | undefined> =>
  new Promise((done) => {
    let text = '';
    const answer = (pid: number | undefined) => {
      info.destroy();
      done(pid);
    };
    info.setEncoding('utf8').on('data', (chunk: string) => {
      text += chunk;
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        // Not all of it yet.
        return;
      }
      const pid =
        typeof parsed === 'object' && parsed !== null && 'child-pid' in parsed
          ? parsed['child-pid']
          : undefined;
      answer(typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0 ? pid : undefined);
    });
    info.once('end', () => answer(undefined));
    info.once('close', () => answer(undefined));
  });

/** What a stack that failed before it was up said, under its name. */
const stackFailure = (tool: NetworkStackTool, result: ExecResult): string => {
  const said = result.output.trim();
  const why =
    said !== ''
      ? said
      : result.killed !== undefined
        ? result.killed
        : `exit code ${result.exitCode}`;
  return why.startsWith(`${tool}: `) ? why : `${tool}: ${why}`;
};

/**
 * Starts the stack against `pid` and answers when it is up, with undefined, or with how it ended
 * when it ended first; `ended` answers when it has ended. pasta forks to the
 * background once the namespace is configured; slirp4netns stays and says so on its ready pipe.
 */
const startStack = (
  exec: ExecProcess,
  stack: SetupStack,
  pid: number,
  call: ExecOptions,
): { up: Promise<ExecResult | undefined>; ended: Promise<ExecResult> } => {
  const args = stackArgs(stack, pid);
  const options: ExecOptions = {
    cwd: call.cwd,
    env: call.env,
    timeoutMs: call.timeoutMs,
    signal: call.signal,
  };
  if (stack.tool === 'pasta') {
    const ended = exec(stack.path, args, options);
    return { up: ended.then((result) => (result.exitCode === 0 ? undefined : result)), ended };
  }
  let ready: () => void = () => {};
  const isUp = new Promise<undefined>((done) => {
    ready = () => done(undefined);
  });
  // Its exit pipe stays open, and closes when the runner stops it or Foedrum ends.
  const pipes = {
    count: 2,
    onPipes: ([readyPipe]: readonly Duplex[]) => readyPipe?.once('data', ready),
  };
  const ended = exec(stack.path, args, { ...options, pipes });
  return { up: Promise.race([isUp, ended]), ended };
};

/** Why a setup did not start when bwrap told no pid it could be read by. */
const NO_PID = 'bwrap gave no child pid on its --info-fd';

/**
 * A setup's line in bwrap with a network namespace of its own, which the stack joins before the
 * line runs, and which ends with bwrap. A stack that fails before it is up stops bwrap
 * before the line runs, and the run reads `unstarted` with what it said.
 */
const inOwnNamespace = async (
  exec: ExecProcess,
  bwrap: string,
  stack: SetupStack,
  args: string[],
  call: ExecOptions,
): Promise<ExecResult> => {
  const stopBwrap = new AbortController();
  const stopStack = new AbortController();
  const stoppedBy = (own: AbortSignal) =>
    call.signal === undefined ? own : AbortSignal.any([call.signal, own]);
  let failure: string | undefined;
  let attaching: Promise<unknown> = Promise.resolve();
  // Only while bwrap runs: a stack Foedrum stops once bwrap has ended, at its deadline too, did
  // not fail.
  let bwrapEnded = false;
  const fail = (why: string) => {
    if (bwrapEnded) return;
    failure = why;
    stopBwrap.abort();
  };
  const attach = async ([info, block, data]: readonly Duplex[]) => {
    data?.end(`nameserver ${NAMESPACE_DNS}\n`);
    const pid = info === undefined ? undefined : await childPid(info);
    if (pid === undefined) {
      fail(NO_PID);
      return;
    }
    const run = startStack(exec, stack, pid, { ...call, signal: stoppedBy(stopStack.signal) });
    const failed = await run.up;
    if (failed === undefined) block?.end('1');
    else fail(stackFailure(stack.tool, failed));
    await run.ended;
  };
  const result = await exec(bwrap, args, {
    ...call,
    shell: false,
    signal: stoppedBy(stopBwrap.signal),
    pipes: {
      count: 3,
      onPipes: (pipes) => {
        attaching = attach(pipes);
      },
    },
  });
  bwrapEnded = true;
  stopStack.abort();
  await attaching;
  const own = sandboxRun('bwrap', result);
  if (own !== result || call.signal?.aborted === true) return own;
  if (failure === undefined) return result;
  // bwrap that failed under its own name says why, also when Foedrum stopped it for want of a
  // pid before the runner saw it end.
  return failure === NO_PID && result.stderr.startsWith('bwrap: ')
    ? unstarted(result.stderr.trim())
    : unstarted(failure);
};

/**
 * The run of a sandbox, read as a check that could not start when the sandbox itself failed:
 * bwrap and sandbox-exec name themselves at the start of what they write then, before the
 * command line runs.
 */
const sandboxRun = (tool: string, result: ExecResult): ExecResult =>
  result.killed === undefined &&
  result.signal === undefined &&
  result.exitCode !== null &&
  result.exitCode !== 0 &&
  result.stderr.startsWith(`${tool}: `)
    ? unstarted(result.stderr.trim())
    : result;

/**
 * A process runner that starts each command line (`shell: true`) in the check sandbox of the
 * platform, and every other call as `exec` would. On native Windows a line runs as before.
 */
export function sandboxedChecks(options: SandboxedChecksOptions): ExecProcess {
  const { exec, platform = process.platform, realPath = realPathOf } = options;
  const { gitDirOf = worktreeGitDir, temp = systemTemp, network = false } = options;
  const { borrowedOf = borrowedStores, borrowsFrom = () => false } = options;
  const { lentTo = () => undefined } = options;
  const storesOf = (repository: string) => borrowedOf(repository).map((store) => realPath(store));
  // The store the configuration lends a repository, where that repository names it: a managed clone
  // made before the configuration named the user's clone does not.
  const lentStore = (repository: string): string[] => {
    const lent = lentTo(repository);
    return lent === undefined ? [] : storesOf(repository).filter((store) => samePath(store, lent));
  };
  const findBwrap = options.findBwrap ?? (() => resolveExecutable('bwrap', { platform }));
  const findStackTool =
    options.findStackTool ?? ((tool: NetworkStackTool) => resolveExecutable(tool, { platform }));
  const readResolvConf = options.readResolvConf ?? readResolvConfFile;
  const readSystemdResolvConf =
    options.readSystemdResolvConf ?? (() => readResolvConfFile(SYSTEMD_RESOLV_CONF));
  const now = options.now ?? Date.now;
  const hasSandboxExec =
    options.hasSandboxExec ?? (() => resolveExecutable(SANDBOX_EXEC, { platform }) !== undefined);
  return async (file, args, call) => {
    if (call.shell !== true || checksRunUnsandboxed(platform)) return exec(file, args, call);
    // Never unsandboxed outside Windows: a check that cannot have its sandbox does not run.
    let paths: CheckSandboxPaths;
    try {
      const gitDir = gitDirOf(call.cwd);
      const worktree = realPath(call.cwd);
      const repository = gitDir === undefined ? undefined : realPath(gitDir);
      // Only a repository in a folder Foedrum alone writes names what it borrows: a brewer or a
      // check writes its worktree, and could plant a record and an alternates file there or in a
      // sibling attempt's.
      const borrows = repository !== undefined && borrowsFrom(repository);
      const own = borrows ? storesOf(repository) : [];
      // A merged tree's git directory borrows from the managed clone, which borrows in turn.
      const lenders = repository === undefined ? [] : [repository, ...own.map(dirname)];
      paths = {
        home: realPath(options.home ?? homedir()),
        worktree,
        gitDir: repository,
        borrowed: [...own, ...lenders.flatMap(lentStore)],
      };
    } catch (error) {
      return unstarted(`the check's sandbox cannot be set up: ${messageOf(error)}`);
    }
    if (platform !== 'darwin') {
      const bwrap = findBwrap();
      if (bwrap === undefined) {
        return unstarted(
          'bubblewrap (bwrap) is not on PATH: check steps run only in its sandbox here; install bubblewrap',
        );
      }
      if (!network) {
        return sandboxRun(
          'bwrap',
          await exec(bwrap, bwrapArgs(paths, file), { ...call, shell: false }),
        );
      }
      const found = { pasta: findStackTool('pasta'), slirp4netns: findStackTool('slirp4netns') };
      const resolvConf = found.pasta === undefined ? undefined : readResolvConf();
      let systemdConf = found.pasta === undefined ? undefined : readSystemdResolvConf();
      if (found.pasta !== undefined && pastaUpstream(resolvConf, systemdConf) !== undefined) {
        const help = await exec(found.pasta, ['--help'], {
          cwd: call.cwd,
          timeoutMs: PASTA_HELP_TIMEOUT_MS,
        });
        // An older pasta cannot take the upstream: as where none is named.
        if (!namesDnsHost(help)) systemdConf = undefined;
      }
      const tool = setupStack(
        { pasta: found.pasta !== undefined, slirp4netns: found.slirp4netns !== undefined },
        resolvConf,
        systemdConf,
      );
      const upstream = pastaUpstream(resolvConf, systemdConf);
      const path = tool === undefined ? undefined : found[tool];
      if (tool === undefined || path === undefined) {
        return unstarted(
          "neither slirp4netns nor pasta (passt) is on PATH: a repository's setup runs only in a network namespace of its own here; install slirp4netns",
        );
      }
      const resolver = resolverIn(realPath);
      const args = bwrapArgs(paths, file, { network, resolver });
      const run = (timeoutMs = call.timeoutMs) =>
        inOwnNamespace(exec, bwrap, { tool, path, upstream }, args, { ...call, timeoutMs });
      const started = now();
      const first = await run();
      if (!lostLoopbackRace(first)) return first;
      // bwrap's loopback failure ends a run before its line, so it runs once more, with the time
      // the first left; a line that wrote those words itself and failed runs again too.
      const spent = now() - started;
      const second = await run(
        call.timeoutMs === undefined ? undefined : Math.max(0, call.timeoutMs - spent),
      );
      return lostLoopbackRace(second)
        ? unstarted(`${bwrapSaid(second)}, twice: ${LOOPBACK_RACE}`)
        : second;
    }
    if (!hasSandboxExec()) {
      return unstarted(`${SANDBOX_EXEC} is not there: check steps run only in its sandbox here`);
    }
    let folder: string;
    try {
      folder = temp.make();
    } catch (error) {
      return unstarted(`the check's temporary folder cannot be made: ${messageOf(error)}`);
    }
    // A folder the check made hard to remove leaves its result as it is, with a line about it.
    const removed = async (result: ExecResult): Promise<ExecResult> => {
      try {
        await temp.remove(folder);
        return result;
      } catch (error) {
        const line = `foedrum: the check's temporary folder ${folder} was left: ${messageOf(error)}\n`;
        return { ...result, stderr: `${result.stderr}${line}`, output: `${result.output}${line}` };
      }
    };
    let real: string;
    try {
      real = realPath(folder);
    } catch (error) {
      return removed(unstarted(`the check's sandbox cannot be set up: ${messageOf(error)}`));
    }
    // An empty home the check may write, as bwrap's hidden one is.
    const env = { ...(call.env ?? process.env), TMPDIR: real, HOME: real };
    let result: ExecResult;
    try {
      const args = seatbeltArgs({ ...paths, temp: real }, file, { network });
      result = await exec(SANDBOX_EXEC, args, { ...call, env, shell: false });
    } catch (error) {
      await removed({ exitCode: null, stdout: '', stderr: '', output: '' });
      throw error;
    }
    return removed(sandboxRun('sandbox-exec', result));
  };
}
